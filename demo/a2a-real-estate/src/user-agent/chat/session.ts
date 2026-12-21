/**
 * One chat with the user's agent: a deterministic flow from the user's task to an agreed price,
 * streamed to the page as `ChatEvent`s.
 *
 *   task → criteria → registry search → verification of each entry → listings filter → the user's
 *   pick → A2A negotiation (with the seller agent's authorization request as a QR card) → agreement
 *   → prepare it, or negotiate another house
 *
 * The scenes always run in this order; a language model may only read the task (validated, with the
 * rule-based reader as fallback) and phrase the narration (src/user-agent/narrator.ts).
 *
 * The trust rules are this file's reason to exist:
 *  - only a VERIFIED entry leads to listings, and a refused one shows its verdict, never its houses;
 *  - the listings URL is the one the publisher signed (the authenticated extension), never a value
 *    from the registry or from an unsigned part of the entry;
 *  - the A2A client connects to the card whose bytes the signed digest matched, never to the
 *    registry's URL or a card fetched again;
 *  - a pick names a matching house of a verified seller of this chat, or it is refused and recorded.
 *
 * Every capability is injected, so a test runs the whole flow without a network.
 */

import { randomUUID } from 'node:crypto'

import { AgentCard } from '@a2a-js/sdk'

import { AuditLog } from '../../core/audit'
import { LISTINGS_EXTENSION } from '../../core/profiles'
import { AiCatalogEntry, Verdict, VerificationEvidence, VerificationResult } from '../../core/types'
import { urnPublisherDomain, verifyEntry, VerifierOptions } from '../../core/verify'
import { SearchResult } from '../../registry/search'
import { BANK, MORTGAGE_VCT } from '../../shared/cast'
import { ListingsExtension, parseListingsDocument } from '../../shared/listings'
import { BuyerTerms } from '../../shared/negotiation'
import { pause } from '../../shared/pace'
import { Criteria, matchListing, MISSING_CRITERIA, readCriteria, validCriteria } from '../criteria'
import { Narration, Narrator } from '../narrator'
import { AuthorizationUpdate, NegotiateOptions, NegotiationOutcome, NegotiationRun } from '../negotiator'
import { SELLER_AGENT_QUERY } from '../registry-client'
import {
  AgentMessageEvent,
  AgreementEvent,
  AuthorizationEvent,
  ChatEvent,
  foldEvents,
  ListingsEvent,
  ListingView,
  NegotiationEvent,
  NegotiationStep,
} from './events'

export interface ChatDependencies {
  /** The registry's address, for the search card. */
  registry: string
  /** The name of the registrar this agent trusts, for the narration. */
  registrar: string
  /** ARD search for seller agents (A2A agent cards). */
  search(text: string): Promise<SearchResult[]>
  /** The publisher's own entry behind a search result. */
  fetchEntry(
    publisher: string,
    identifier: string,
    version: string | undefined
  ): Promise<{ entry?: AiCatalogEntry; unreadable: Array<{ url: string; reason: string }> }>
  /** Trust anchors, resolver, presentation verifier and fetch for the verification engine. */
  verifierOptions(): Promise<VerifierOptions>
  /** The JSON at a listings URL. */
  fetchListings(url: string): Promise<unknown>
  negotiate(options: NegotiateOptions): NegotiationRun
  narrator: Narrator
  /** A language model's reading of the task; used only if `validCriteria` accepts it. */
  readCriteria?(text: string): Promise<unknown>
  /** Present from the simulated holder; set only when SIMULATED_HOLDER=true. */
  presentSimulated?(request: string): Promise<void>
  audit: AuditLog
  /**
   * For recordings: each message shows the agent typing for this long before its text, and the
   * search and each verification stay pending at least this long. 0 by default.
   */
  paceMs?: number
  /** How the pace waits; tests count the waits instead of sleeping. */
  pause?(ms: number): Promise<void>
  now?(): Date
  newId?(): string
}

/** A request the chat cannot take now, with the HTTP status the server answers it with. */
export class ChatError extends Error {
  public constructor(
    public readonly status: 400 | 404 | 409,
    message: string
  ) {
    super(message)
    this.name = 'ChatError'
  }
}

/** A seller the search verified, with what a later verification needs. */
interface VerifiedSeller {
  identifier: string
  name: string
  result: VerificationResult
  search: SearchResult
  /** The position of its verification card. */
  index: number
}

/** A seller this chat verified and found a matching house with: the only sellers a pick may name. */
interface PickableSeller {
  identifier: string
  name: string
  /** The card whose bytes the publisher's signed digest matched, at the latest verification. */
  card: AgentCard
  listings: ListingView[]
  /** The registry result it was found by, and the position of its verification card: a pick verifies it again. */
  search: SearchResult
  verification: number
}

interface Negotiation {
  id: string
  seller: PickableSeller
  listing: ListingView
  event: NegotiationEvent
  steps: NegotiationStep[]
  /** The first step of the current card: the steps before the QR card stay on the first one. */
  segmentStart: number
  run?: NegotiationRun
  authorization?: AuthorizationEvent
  /** The simulated holder was asked to present: every view of this authorization says so. */
  simulated: boolean
  cancelRequested: boolean
}

type ReadResult =
  | { criteria: Criteria; readBy: 'llm' | 'rules' }
  | { missing: string[] }
  | { conflict: { target: number; limit: number } }

const CRITERIA_KEYS = Object.keys(MISSING_CRITERIA) as Array<keyof Criteria>

/** The authorization states in which a presentation can still be made. */
const AWAITING_PRESENTATION: AuthorizationEvent['state'][] = ['requested', 'wallet-fetched']

/** The buyer's terms from the user's numbers: the opening offer and the raise are the agent's. */
export function buyerTerms(criteria: Criteria): BuyerTerms {
  const target = Math.round(criteria.target)
  const limit = Math.round(criteria.limit)
  return { target, limit, opening: Math.max(1, target - 10_000), step: 8_000 }
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`

/**
 * The name of a requested credential, when it is the buyer's mortgage pre-approval: the buyer's agent
 * knows the credential its user holds, so the card can name it. Nothing for a type it does not know.
 */
function buyersCredential(type: string | undefined): Pick<AuthorizationEvent, 'credentialName'> {
  return type === MORTGAGE_VCT ? { credentialName: BANK.credentialName } : {}
}

/**
 * Whose answer a running negotiation waits for, so the timeline can show that side typing: the
 * seller agent after each move of the buyer's agent and while it is still working, the buyer's agent
 * after a counter. Nobody while the QR card waits for the user or after a refused presentation, and
 * nobody once the exchange ended.
 */
function nextSpeaker(negotiation: Negotiation): NegotiationEvent['typing'] {
  if (negotiation.event.state !== 'running') return undefined
  const authorization = negotiation.authorization?.state
  if (authorization && authorization !== 'verified' && authorization !== 'authorized') return undefined
  const last = negotiation.steps[negotiation.steps.length - 1]
  if (!last) return 'buyer'
  if (last.from === 'buyer') return last.move === 'walk-away' ? undefined : 'seller'
  if (last.move === 'counter') return 'buyer'
  // `auth-required` past the QR card: the wallet has answered, and the seller agent goes on.
  return last.taskState === 'working' || last.taskState === 'auth-required' ? 'seller' : undefined
}

export class ChatSession {
  private folded: ChatEvent[] = []
  private readonly listeners = new Set<(event: ChatEvent) => void>()
  private readonly now: () => Date
  private readonly newId: () => string
  private readonly paceMs: number
  private readonly pause: (ms: number) => Promise<void>

  /** A message is being worked on (criteria, search, verification, listings). */
  private working = false
  private readonly userTexts: string[] = []
  private partial: Partial<Criteria> = {}
  private criteria?: Criteria
  private pending?: AgentMessageEvent

  private listings?: Omit<ListingsEvent, 'id' | 'at' | 'kind' | 'pickable'>
  private pickable = false
  private readonly sellers = new Map<string, PickableSeller>()
  /** One A2A context per seller: the seller agent authorizes a context once. */
  private readonly contexts = new Map<string, string>()
  private running?: Negotiation
  private readonly agreements = new Map<string, AgreementEvent>()
  /** Negotiation callbacks arrive synchronously from the stream; this keeps their events in order. */
  private queue: Promise<void> = Promise.resolve()

  public constructor(private readonly deps: ChatDependencies) {
    this.now = deps.now ?? (() => new Date())
    this.newId = deps.newId ?? randomUUID
    this.paceMs = deps.paceMs ?? 0
    this.pause = deps.pause ?? pause
  }

  /** Every event so far, folded: an event replaced in place appears once, where it first appeared. */
  public events(): ChatEvent[] {
    return [...this.folded]
  }

  public subscribe(listener: (event: ChatEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  public get busy(): boolean {
    return this.working || this.running !== undefined
  }

  // ---------- The user's requests ----------

  public message(text: string): Promise<void> {
    const trimmed = text.trim()
    if (!trimmed) throw new ChatError(400, 'the message is empty')
    if (this.busy) throw new ChatError(409, 'the agent is still working on this chat')
    this.working = true
    return this.handleMessage(trimmed)
      .catch((error: unknown) => this.fail(error))
      .finally(() => {
        this.working = false
      })
  }

  public pick(identifier: string, listingId: string): Promise<void> {
    if (this.busy) throw new ChatError(409, 'the agent is still working on this chat')
    const seller = this.sellers.get(identifier)
    const listing = seller?.listings.find((candidate) => candidate.id === listingId)
    const refusal = !this.pickable
      ? 'the houses are not open for a pick now'
      : !seller
        ? `${identifier} is not a verified seller with a matching house in this chat`
        : !listing
          ? `${seller.name} lists no ${listingId}`
          : !listing.matches
            ? `${listingId} does not match the criteria`
            : undefined
    if (refusal || !seller || !listing) {
      // A pick is the user's decision to engage a seller agent; refusing one is a trust decision too.
      this.deps.audit.record('engagement_refused', identifier, 'NOT_PICKABLE', { listingId, reason: refusal })
      throw new ChatError(400, `refused: ${refusal}`)
    }

    const id = this.newId()
    const negotiation: Negotiation = {
      id,
      seller,
      listing,
      steps: [],
      segmentStart: 0,
      simulated: false,
      cancelRequested: false,
      event: {
        id: `negotiation-${id}`,
        at: '',
        kind: 'negotiation',
        negotiationId: id,
        listing: { id: listing.id, title: listing.title, askingPrice: listing.askingPrice, currency: listing.currency },
        seller: seller.name,
        state: 'running',
        steps: [],
      },
    }
    // Set before anything is awaited, so a second request finds the chat busy.
    this.running = negotiation
    this.pickable = false
    return this.runNegotiation(negotiation)
      .catch((error: unknown) => this.fail(error))
      .finally(() => {
        if (this.running === negotiation) this.running = undefined
      })
  }

  public agreement(negotiationId: string, action: 'prepare' | 'another'): Promise<void> {
    if (action !== 'prepare' && action !== 'another') throw new ChatError(400, `unknown action ${String(action)}`)
    if (this.busy) throw new ChatError(409, 'the agent is still working on this chat')
    const agreement = this.agreements.get(negotiationId)
    if (!agreement) throw new ChatError(404, 'no agreement for this negotiation')
    if (!agreement.actionable) throw new ChatError(409, 'this agreement was already answered')
    this.working = true
    return this.answerAgreement(agreement, action)
      .catch((error: unknown) => this.fail(error))
      .finally(() => {
        this.working = false
      })
  }

  /**
   * Present to the waiting request from the in-process holder instead of a phone. Labelled as
   * simulated on the QR card and in the audit before anything is presented: the seller agent's next
   * update may arrive before the presentation call returns.
   */
  public presentSimulated(negotiationId: string): Promise<void> {
    const present = this.deps.presentSimulated
    if (!present) throw new ChatError(404, 'the simulated holder is off (SIMULATED_HOLDER=true turns it on)')
    const negotiation = this.running
    const authorization = negotiation?.authorization
    if (!negotiation || negotiation.id !== negotiationId || !authorization) {
      throw new ChatError(409, 'no negotiation of this chat is waiting for a presentation')
    }
    if (!AWAITING_PRESENTATION.includes(authorization.state) || negotiation.simulated) {
      throw new ChatError(409, 'the request is no longer waiting for a presentation')
    }

    negotiation.simulated = true
    this.emitAuthorization(negotiation, authorization)
    this.deps.audit.record('authorization', negotiation.seller.name, 'presentation submitted (simulated holder)', {
      negotiationId,
      note: "in-process holder, not the user's phone",
    })
    return present(authorization.request).catch((error: unknown) => {
      this.emitError(`The simulated holder could not present: ${(error as Error).message}`)
    })
  }

  public cancel(negotiationId: string): Promise<void> {
    const negotiation = this.running
    if (!negotiation || negotiation.id !== negotiationId) throw new ChatError(409, 'no such negotiation is running')
    negotiation.cancelRequested = true
    if (!negotiation.run) return Promise.resolve()
    return negotiation.run.cancel().catch((error: unknown) => {
      this.emitError(`The negotiation could not be cancelled: ${(error as Error).message}`)
    })
  }

  // ---------- Criteria ----------

  private async handleMessage(text: string): Promise<void> {
    this.emit({ id: `user-${this.newId()}`, at: '', kind: 'user-message', text })
    if (this.criteria) {
      // A search that failed (the registry or the verifier was down) is tried again on the next message.
      if (this.listings) await this.say({ kind: 'task-set' })
      else await this.discover(this.criteria)
      return
    }
    this.userTexts.push(text)

    const read = await this.read(text)
    if ('missing' in read) {
      await this.say({ kind: 'ask-criteria', missing: read.missing })
      return
    }
    if ('conflict' in read) {
      await this.say({ kind: 'criteria-conflict', ...read.conflict })
      return
    }
    this.criteria = read.criteria
    this.emit({ id: 'criteria', at: '', kind: 'criteria', criteria: read.criteria, readBy: read.readBy })
    await this.discover(read.criteria)
  }

  /** The model's reading of the whole conversation if valid; otherwise the rules, over every message so far. */
  private async read(text: string): Promise<ReadResult> {
    if (this.deps.readCriteria) {
      try {
        const value = await this.deps.readCriteria(this.userTexts.join('\n'))
        if (validCriteria(value)) {
          const { minFloors, minFloorArea, target, limit } = value
          return { criteria: { minFloors, minFloorArea, target, limit }, readBy: 'llm' }
        }
      } catch {
        // The rules read the task instead; a model is never required.
      }
    }

    const merged: Partial<Criteria> = { ...this.partial, ...readCriteria(text) }
    for (const key of CRITERIA_KEYS) {
      const value = merged[key]
      const usable =
        typeof value === 'number' &&
        Number.isFinite(value) &&
        value > 0 &&
        (key !== 'minFloors' || Number.isInteger(value))
      if (!usable) delete merged[key]
    }
    this.partial = merged
    const missing = CRITERIA_KEYS.filter((key) => merged[key] === undefined)
    if (missing.length) return { missing: missing.map((key) => MISSING_CRITERIA[key]) }
    if (!validCriteria(merged)) {
      const conflict = { target: merged.target as number, limit: merged.limit as number }
      // Both are asked for again: which of the two was meant is the user's call.
      delete this.partial.target
      delete this.partial.limit
      return { conflict }
    }
    return { criteria: merged, readBy: 'rules' }
  }

  // ---------- Discovery and verification ----------

  private async discover(criteria: Criteria): Promise<void> {
    const searching = await this.say({ kind: 'searching' }, true)
    const started = this.now().getTime()
    let results: SearchResult[]
    try {
      results = await this.deps.search(SELLER_AGENT_QUERY)
    } catch (error) {
      this.settle(searching)
      this.emitError(`The registry at ${this.deps.registry} could not be searched: ${(error as Error).message}`)
      return
    }
    await this.paced(started)
    this.settle(searching)
    this.emit({
      id: 'search',
      at: '',
      kind: 'search',
      query: SELLER_AGENT_QUERY,
      registry: this.deps.registry,
      results: results.map((result) => ({
        identifier: result.identifier,
        displayName: result.displayName ?? result.identifier,
        publisher: urnPublisherDomain(result.identifier) ?? '',
        score: result.score,
        source: result.source,
      })),
    })
    if (!results.length) {
      await this.say({ kind: 'no-results' })
      return
    }

    const verifying = await this.say(
      { kind: 'verifying', results: results.length, registrar: this.deps.registrar },
      true
    )
    const options = await this.verifierOptions()
    // One after another, not in parallel: the entries share an issuer, and concurrent first
    // resolutions of one DID collide in Credo's persisted DID cache.
    const verified: VerifiedSeller[] = []
    for (const [index, result] of results.entries()) {
      const outcome = await this.verify(result, index, options)
      if (outcome.result?.verdict === Verdict.Verified) {
        verified.push({
          identifier: result.identifier,
          name: outcome.name,
          result: outcome.result,
          search: result,
          index,
        })
      }
    }
    this.settle(verifying)

    if (!verified.length) {
      await this.say({ kind: 'none-verified', refused: results.length })
      return
    }
    const reading = await this.say(
      { kind: 'verified', verified: verified.length, refused: results.length - verified.length },
      true
    )
    await this.readListings(verified, criteria)
    this.settle(reading)

    const houses = [...this.sellers.values()].reduce(
      (count, seller) => count + seller.listings.filter((listing) => listing.matches).length,
      0
    )
    await this.say(houses ? { kind: 'pick', houses, sellers: this.sellers.size } : { kind: 'no-match' })
    this.pickable = this.sellers.size > 0
    this.emitListings()
  }

  /** The injected options, with the listings extension always required: the houses are read from it. */
  private async verifierOptions(): Promise<VerifierOptions> {
    const options = await this.deps.verifierOptions()
    const required = new Set([...(options.requiredExtensions ?? []), LISTINGS_EXTENSION])
    return { ...options, requiredExtensions: [...required] }
  }

  private async verify(
    result: SearchResult,
    index: number,
    options: VerifierOptions
  ): Promise<{ name: string; result?: VerificationResult }> {
    const id = `verification-${index}`
    const publisher = urnPublisherDomain(result.identifier)
    let name = result.displayName ?? publisher ?? result.identifier
    this.emit({ id, at: '', kind: 'verification', identifier: result.identifier, seller: name, state: 'pending' })
    const started = this.now().getTime()

    let verdict: Verdict | 'UNAVAILABLE'
    let evidence: VerificationEvidence
    let verification: VerificationResult | undefined
    const refused = (detail: string, check?: 'publisher-identifier'): VerificationEvidence => ({
      entryIdentifier: result.identifier,
      publisherDomain: publisher,
      checks: check ? [{ check, passed: false, detail }] : [],
      failureDetail: detail,
    })

    if (!publisher) {
      // Without a publisher domain there is no authoritative entry to read, and nothing the registry
      // holds may stand in for one.
      verdict = Verdict.NoPublisherManifest
      evidence = refused(
        'the identifier is not urn:air:<publisher domain>:…, so there is no publisher to verify',
        'publisher-identifier'
      )
    } else {
      let entry: AiCatalogEntry | undefined
      let unreadable: Array<{ url: string; reason: string }> = []
      try {
        const fetched = await this.deps.fetchEntry(publisher, result.identifier, result.version)
        entry = fetched.entry
        unreadable = fetched.unreadable
      } catch (error) {
        unreadable = [{ url: `https://${publisher}`, reason: (error as Error).message }]
      }
      if (!entry) {
        const problems = unreadable.map((item) => `${item.url}: ${item.reason}`).join('; ')
        verdict = 'UNAVAILABLE'
        evidence = refused(
          `${publisher} does not list ${result.identifier}${result.version ? ` version ${result.version}` : ''}` +
            (problems ? ` (${problems})` : '')
        )
      } else {
        name = entry.displayName ?? name
        try {
          verification = await verifyEntry(entry, options)
          verdict = verification.verdict
          evidence = verification.evidence
        } catch (error) {
          // Fail closed: a verification that could not finish is not a verification.
          verdict = 'UNAVAILABLE'
          evidence = refused(`the verification could not finish: ${(error as Error).message}`)
        }
      }
    }

    const record = this.deps.audit.record('verification', name, verdict, evidence)
    await this.paced(started)
    this.emit({
      id,
      at: '',
      kind: 'verification',
      identifier: result.identifier,
      seller: name,
      state: 'done',
      verdict,
      evidence,
      auditId: record.id,
    })
    return { name, result: verification }
  }

  // ---------- Listings ----------

  private async readListings(verified: VerifiedSeller[], criteria: Criteria): Promise<void> {
    const groups: ListingsEvent['groups'] = []
    const withoutMatches: string[] = []

    for (const { identifier, name, result, search, index } of verified) {
      // The registered name: the registrar's credential says it, not the seller's own documents.
      const seller = result.evidence.registration?.legalName ?? name
      const refuse = (reason: string, url?: string) => {
        this.deps.audit.record('engagement_refused', seller, 'LISTINGS_REFUSED', { identifier, url, reason })
        withoutMatches.push(`${seller}: ${reason}`)
      }

      // The URL the publisher signed, and nothing else: the registry's copy of the entry and any
      // unsigned member of it are never read for it.
      const extension = result.authenticatedExtensions?.[LISTINGS_EXTENSION] as ListingsExtension | undefined
      const url = typeof extension?.url === 'string' ? extension.url : undefined
      if (!url) {
        refuse('its signed entry names no listings URL')
        continue
      }
      if (!url.startsWith('https://')) {
        refuse('its signed listings URL is not https', url)
        continue
      }
      const card = result.card
      if (!card || typeof card !== 'object' || Array.isArray(card)) {
        refuse('its verified agent card is not a JSON object, so it cannot be engaged', url)
        continue
      }

      let raw: unknown
      try {
        raw = await this.deps.fetchListings(url)
      } catch (error) {
        refuse(`its listings could not be read: ${(error as Error).message}`, url)
        continue
      }
      const parsed = parseListingsDocument(raw)
      if ('problem' in parsed) {
        refuse(`its listings were refused: ${parsed.problem}`, url)
        continue
      }

      const listings: ListingView[] = parsed.document.listings.map((listing) => {
        const verdict = matchListing(listing, criteria)
        return verdict.matches ? { ...listing, matches: true } : { ...listing, matches: false, reason: verdict.reason }
      })
      if (!listings.some((listing) => listing.matches)) {
        const reasons = [...new Set(listings.map((listing) => listing.reason))].join('; ')
        withoutMatches.push(
          listings.length
            ? `${seller}: none of its ${plural(listings.length, 'listing')} matches (${reasons})`
            : `${seller}: no listings`
        )
        continue
      }
      groups.push({ seller, identifier, listings })
      this.sellers.set(identifier, {
        identifier,
        name: seller,
        card: card as AgentCard,
        listings,
        search,
        verification: index,
      })
    }
    this.listings = { groups, withoutMatches }
  }

  private emitListings(): void {
    if (!this.listings) return
    this.emit({ id: 'listings', at: '', kind: 'listings', ...this.listings, pickable: this.pickable })
  }

  // ---------- Negotiation ----------

  private async runNegotiation(negotiation: Negotiation): Promise<void> {
    const { seller, listing } = negotiation
    const criteria = this.criteria as Criteria
    const terms = buyerTerms(criteria)
    this.emitListings()
    this.emit({
      id: `user-${this.newId()}`,
      at: '',
      kind: 'user-message',
      text: `Negotiate the ${listing.title} (${listing.id}) with ${seller.name}.`,
    })
    // Verified again here, as the user engages it: a registration suspended or an entry changed since
    // the search must stop the negotiation, and the card to connect to is the one verified now.
    if (!(await this.verifyAgain(seller))) {
      negotiation.event.state = 'failed'
      return
    }
    await this.say({
      kind: 'negotiating',
      seller: seller.name,
      title: listing.title,
      askingPrice: listing.askingPrice,
      opening: terms.opening,
      target: terms.target,
      limit: terms.limit,
    })
    this.emitNegotiation(negotiation)

    let contextId = this.contexts.get(seller.identifier)
    if (!contextId) {
      contextId = this.newId()
      this.contexts.set(seller.identifier, contextId)
    }

    let outcome: NegotiationOutcome
    try {
      negotiation.run = this.deps.negotiate({
        card: seller.card,
        listing: negotiation.event.listing,
        terms,
        contextId,
        onStep: (step) =>
          this.enqueue(() => {
            negotiation.steps.push(step)
            this.emitNegotiation(negotiation)
          }),
        onAuthorization: (update) => this.enqueue(() => this.onAuthorization(negotiation, update)),
        onTask: (task) => {
          if (task.contextId) this.contexts.set(seller.identifier, task.contextId)
        },
      })
      if (negotiation.cancelRequested) void negotiation.run.cancel().catch(() => undefined)
      outcome = await negotiation.run.outcome
    } catch (error) {
      outcome = { kind: 'failed', reason: (error as Error).message }
    }
    // Every step and authorization update the stream reported is shown before the outcome.
    await this.queue
    await this.conclude(negotiation, outcome)
  }

  /**
   * The seller's entry verified once more. When it still verifies, its freshly verified card replaces
   * the one from the search; otherwise the seller leaves the listings and the refusal is recorded.
   */
  private async verifyAgain(seller: PickableSeller): Promise<boolean> {
    const { result } = await this.verify(seller.search, seller.verification, await this.verifierOptions())
    const card = result?.card
    if (result?.verdict === Verdict.Verified && card && typeof card === 'object' && !Array.isArray(card)) {
      seller.card = card as AgentCard
      return true
    }

    const verdict = result?.verdict ?? 'UNAVAILABLE'
    const detail = result?.evidence.failureDetail ?? 'its entry could not be verified'
    this.deps.audit.record('engagement_refused', seller.name, verdict, {
      identifier: seller.identifier,
      reason: 'the seller is not VERIFIED at engagement time',
      detail,
    })
    this.sellers.delete(seller.identifier)
    if (this.listings) {
      this.listings = {
        groups: this.listings.groups.filter((group) => group.identifier !== seller.identifier),
        withoutMatches: [...this.listings.withoutMatches, `${seller.name}: no longer verified (${verdict})`],
      }
    }
    await this.say({ kind: 'no-longer-verified', seller: seller.name, verdict, detail })
    this.pickable = this.sellers.size > 0
    this.emitListings()
    return false
  }

  private async onAuthorization(negotiation: Negotiation, update: AuthorizationUpdate): Promise<void> {
    const previous = negotiation.authorization
    const seller = negotiation.seller.name
    if (!previous) {
      // The timeline so far stays where it is; what follows the QR card goes on a card after it.
      negotiation.event = { ...negotiation.event, state: 'continued' }
      this.emitNegotiation(negotiation)
      this.deps.audit.record('authorization', seller, 'authorization requested', {
        negotiationId: negotiation.id,
        listingId: negotiation.listing.id,
        verifier: update.clientId,
        via: 'OID4VP In-Task Auth extension',
        requested: update.requested,
      })
      await this.say({ kind: 'authorization', seller, credential: BANK.credentialName })
    }

    const event: AuthorizationEvent = {
      id: `authorization-${negotiation.id}`,
      at: '',
      kind: 'authorization',
      negotiationId: negotiation.id,
      seller,
      request: update.request,
      state: update.state,
      expiresAt: update.expiresAt,
      requested: update.requested,
      ...buyersCredential(update.requested?.credentialType),
      result: update.result,
      source: previous?.source,
    }
    this.emitAuthorization(negotiation, event)
    if (!previous) {
      negotiation.segmentStart = negotiation.steps.length
      negotiation.event = {
        ...negotiation.event,
        id: `${negotiation.event.id}-continued`,
        state: 'running',
        continuation: true,
      }
      this.emitNegotiation(negotiation)
    } else if (update.state !== previous.state) {
      // Who the timeline waits for follows the request: the seller agent once the wallet has answered.
      this.emitNegotiation(negotiation)
    }

    const source = negotiation.authorization?.source
    if (update.state !== previous?.state) {
      if (update.state === 'authorized') {
        this.deps.audit.record('authorization', seller, 'presentation accepted by the seller agent', {
          negotiationId: negotiation.id,
          source,
        })
      } else if (update.state === 'denied' || update.state === 'expired') {
        this.deps.audit.record('denial', seller, update.result?.reason ?? update.state, {
          negotiationId: negotiation.id,
          presentation: update.result && { ...update.result, source },
        })
      }
    }
  }

  /**
   * The QR card, with who presented: the simulated holder when it was asked to, otherwise a wallet
   * once the request moved without it (nobody here pressed anything, so it was scanned).
   */
  private emitAuthorization(negotiation: Negotiation, event: AuthorizationEvent): void {
    const presented =
      event.state === 'wallet-fetched' ||
      event.state === 'verified' ||
      event.state === 'authorized' ||
      Boolean(event.result?.vpToken)
    const source = negotiation.simulated ? 'simulated' : (event.source ?? (presented ? 'wallet' : undefined))
    const authorization: AuthorizationEvent = { ...event, source }
    negotiation.authorization = authorization
    this.emit(authorization)
  }

  private emitNegotiation(negotiation: Negotiation): void {
    negotiation.event = {
      ...negotiation.event,
      steps: negotiation.steps.slice(negotiation.segmentStart),
      typing: nextSpeaker(negotiation),
    }
    this.emit(negotiation.event)
  }

  /**
   * The outcome, then the narration, then what the user can act on (the agreement card or the
   * houses again), which comes last and only once the chat is free to take the answer.
   */
  private async conclude(negotiation: Negotiation, outcome: NegotiationOutcome): Promise<void> {
    const { listing, seller } = negotiation
    const authorization = negotiation.authorization
    negotiation.event = { ...negotiation.event, state: outcome.kind }
    this.emitNegotiation(negotiation)

    if (outcome.kind === 'agreed') {
      const { agreement } = outcome
      if (authorization?.result) {
        this.deps.audit.record('authorization', seller.name, 'task completed after verified presentation', {
          negotiationId: negotiation.id,
          presentation: { ...authorization.result, source: authorization.source },
          agreement,
        })
      } else if (!authorization) {
        this.deps.audit.record('authorization', seller.name, 'task completed in a context authorized earlier', {
          negotiationId: negotiation.id,
          contextId: this.contexts.get(seller.identifier),
          agreement,
        })
      }
      await this.say({ kind: 'agreed', seller: seller.name, title: listing.title, price: agreement.price })
      const event: AgreementEvent = {
        id: `agreement-${negotiation.id}`,
        at: '',
        kind: 'agreement',
        negotiationId: negotiation.id,
        agreement,
        actionable: true,
      }
      this.agreements.set(negotiation.id, event)
      this.running = undefined
      this.emit(event)
      return
    }

    if (outcome.kind === 'failed') {
      const decided = authorization?.state === 'denied' || authorization?.state === 'expired'
      // A refused presentation is recorded as a denial already; anything else is the seller agent failing.
      if (!decided) {
        this.deps.audit.record('engagement_refused', seller.name, 'UNAVAILABLE', {
          negotiationId: negotiation.id,
          reason: outcome.reason,
        })
      }
      await this.say({ kind: 'failed', title: listing.title, reason: outcome.reason })
    } else if (outcome.kind === 'no-deal') {
      await this.say({ kind: 'no-deal', title: listing.title, reason: outcome.reason })
    } else {
      await this.say({ kind: 'cancelled', title: listing.title })
    }
    // Without a deal the user picks again.
    this.running = undefined
    this.pickable = this.sellers.size > 0
    this.emitListings()
  }

  private async answerAgreement(agreement: AgreementEvent, action: 'prepare' | 'another'): Promise<void> {
    const settled: AgreementEvent = { ...agreement, actionable: false }
    this.agreements.set(agreement.negotiationId, settled)
    this.emit(settled)
    this.emit({
      id: `user-${this.newId()}`,
      at: '',
      kind: 'user-message',
      text: action === 'prepare' ? 'Prepare the agreement.' : 'Negotiate another house.',
    })
    if (action === 'prepare') {
      await this.say({ kind: 'draft', title: agreement.agreement.title, price: agreement.agreement.price })
      this.emit({
        id: `agreement-draft-${agreement.negotiationId}`,
        at: '',
        kind: 'agreement-draft',
        negotiationId: agreement.negotiationId,
        agreement: agreement.agreement,
      })
      return
    }
    await this.say({ kind: 'another' })
    this.pickable = this.sellers.size > 0
    this.emitListings()
  }

  // ---------- Events ----------

  private emit(event: ChatEvent): void {
    const stamped = { ...event, at: this.now().toISOString() } as ChatEvent
    this.folded = foldEvents(this.folded, stamped)
    for (const listener of this.listeners) {
      try {
        listener(stamped)
      } catch {
        // A listener that fails (a closed connection) must not stop the chat.
      }
    }
  }

  private async say(narration: Narration, pending = false): Promise<AgentMessageEvent> {
    const id = `agent-${this.newId()}`
    let text: string
    if (this.paceMs) {
      // The message is written, not printed: the typing indicator first, its text in its place.
      this.emit({ id, at: '', kind: 'agent-message', text: '', typing: true })
      ;[text] = await Promise.all([this.deps.narrator.say(narration), this.pause(this.paceMs)])
    } else {
      text = await this.deps.narrator.say(narration)
    }
    const event: AgentMessageEvent = { id, at: '', kind: 'agent-message', text }
    if (pending) {
      event.pending = true
      this.pending = event
    }
    this.emit(event)
    return event
  }

  /** With a chat pace, the rest of it since `started`: work that took longer is not held further. */
  private async paced(started: number): Promise<void> {
    const rest = this.paceMs - (this.now().getTime() - started)
    if (rest > 0) await this.pause(rest)
  }

  /** The announced work is done: the message stays, without the working indicator. */
  private settle(message: AgentMessageEvent): void {
    this.emit({ ...message, pending: false })
    if (this.pending?.id === message.id) this.pending = undefined
  }

  private enqueue(work: () => void | Promise<void>): void {
    this.queue = this.queue.then(work).catch((error: unknown) => this.fail(error))
  }

  private emitError(message: string): void {
    this.emit({ id: `error-${this.newId()}`, at: '', kind: 'error', message })
  }

  private fail(error: unknown): void {
    if (this.pending) this.settle(this.pending)
    this.emitError((error as Error)?.message ?? String(error))
  }
}
