import { describe, expect, it, vi } from 'vitest'

import { AuditLog } from '../../core/audit'
import { LISTINGS_EXTENSION } from '../../core/profiles'
import { Verdict } from '../../core/types'
import { SearchResult } from '../../registry/search'
import { cardUrl, entryIdentifier, listingsUrl, MORTGAGE_VCT, sellerByKey, sellerOrigin } from '../../shared/cast'
import { Agreement, DEMO_BUYER_TERMS } from '../../shared/negotiation'
import { fetchAuthoritativeEntry } from '../../shared/publisher-catalog'
import { ChatEvent } from '../chat/events'
import { ChatDependencies, ChatError, ChatSession } from '../chat/session'
import { templateNarrator } from '../narrator'
import { NegotiateOptions, NegotiationOutcome, NegotiationRun } from '../negotiator'
import { SELLER_AGENT_QUERY } from '../registry-client'
import { DemoWorld, demoWorld, NOW, REGISTRY, registrySearch, verifierOptions } from './demo-world'

const DEMO_TASK =
  'Find a house currently for sale with 2 floors, at least 75 square meters each. ' +
  'Negotiate the price: target budget 150K$, max acceptable price 175K$.'
const REQUEST = 'openid4vp://?client_id=did%3Akey%3Az6MkVerifier&request_uri=http%3A%2F%2Flocalhost%3A3100%2Fr%2F1'
const REQUESTED = {
  purpose: 'Show a pre-approved mortgage',
  credentialType: MORTGAGE_VCT,
  claims: ['pre_approved', 'lender'],
}

const MAPLE = entryIdentifier(sellerByKey('mapleHomes'))
const RIVERSIDE = entryIdentifier(sellerByKey('riversideRealty'))
const SUNSET = entryIdentifier(sellerByKey('sunsetEstates'))

interface FakeRun {
  options: NegotiateOptions
  settle(outcome: NegotiationOutcome): void
  cancelled: boolean
}

/** The negotiator as the session sees it: each run waits for the test to drive and settle it. */
class FakeNegotiations {
  public readonly runs: FakeRun[] = []

  public readonly negotiate = (options: NegotiateOptions): NegotiationRun => {
    let settle!: (outcome: NegotiationOutcome) => void
    const outcome = new Promise<NegotiationOutcome>((resolve) => (settle = resolve))
    const run: FakeRun = { options, settle, cancelled: false }
    this.runs.push(run)
    return {
      outcome,
      cancel: async () => {
        run.cancelled = true
        settle({ kind: 'cancelled' })
      },
    }
  }

  public async started(count: number): Promise<FakeRun> {
    await vi.waitFor(() => expect(this.runs.length).toBeGreaterThanOrEqual(count))
    return this.runs[count - 1]
  }
}

function agreement(listingId: string, price: number): Agreement {
  return {
    listingId,
    title: 'a house',
    price,
    currency: 'USD',
    seller: 'Maple Homes Ltd',
    lender: 'Harbor Bank',
    agreedAt: NOW.toISOString(),
  }
}

/** A seller agent that asks for the pre-approval and, once it was presented, agrees at `price`. */
function authorizeAndAgree(run: FakeRun, price: number) {
  const { onStep, onAuthorization } = run.options
  onStep({ from: 'buyer', text: 'We would like to buy and offer 140,000 USD.', move: 'open', amount: 140_000 })
  onStep({ from: 'seller', text: 'Present a Mortgage Pre-Approval.', taskState: 'auth-required' })
  const base = { request: REQUEST, clientId: 'did:key:z6MkVerifier', requested: REQUESTED }
  onAuthorization({ ...base, state: 'requested' })
  onAuthorization({ ...base, state: 'wallet-fetched' })
  onAuthorization({ ...base, state: 'verified' })
  onAuthorization({ ...base, state: 'authorized' })
  onStep({ from: 'seller', text: 'Our final price is 168,000 USD.', move: 'counter', amount: price, final: true })
  onStep({ from: 'buyer', text: `We accept ${price}.`, move: 'accept', amount: price })
  onAuthorization({
    ...base,
    state: 'authorized',
    result: { sessionId: 's-1', outcome: 'authorized', claims: { lender: 'Harbor Bank' }, vpToken: 'eyJ' },
  })
  run.settle({ kind: 'agreed', agreement: agreement(run.options.listing.id, price) })
}

function agree(run: FakeRun, price: number) {
  run.options.onStep({ from: 'buyer', text: 'open', move: 'open', amount: 140_000 })
  run.settle({ kind: 'agreed', agreement: agreement(run.options.listing.id, price) })
}

async function chat(overrides: Partial<ChatDependencies> & { world?: DemoWorld } = {}) {
  const { world: given, ...rest } = overrides
  const world = given ?? (await demoWorld())
  const audit = new AuditLog()
  const negotiations = new FakeNegotiations()
  const fetched: string[] = []
  let ids = 0
  const deps: ChatDependencies = {
    registry: REGISTRY,
    registrar: 'Real Estate Registry',
    search: registrySearch(world),
    fetchEntry: (publisher, identifier, version) =>
      fetchAuthoritativeEntry(publisher, identifier, version, world.fetchFn),
    verifierOptions: async () => verifierOptions(world),
    fetchListings: async (url) => {
      fetched.push(url)
      const response = await world.fetchFn(url)
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return response.json()
    },
    negotiate: negotiations.negotiate,
    narrator: templateNarrator,
    audit,
    now: () => NOW,
    newId: () => `id-${++ids}`,
    ...rest,
  }
  const session = new ChatSession(deps)
  const all = <K extends ChatEvent['kind']>(kind: K) =>
    session.events().filter((event): event is Extract<ChatEvent, { kind: K }> => event.kind === kind)
  const one = <K extends ChatEvent['kind']>(kind: K) => all(kind)[0]
  const last = <K extends ChatEvent['kind']>(kind: K) => all(kind).at(-1) as Extract<ChatEvent, { kind: K }>
  const said = () => all('agent-message').map((event) => event.text)
  return { session, world, audit, negotiations, fetched, deps, all, one, last, said }
}

const refusalOf = (call: () => unknown) => {
  try {
    call()
  } catch (error) {
    return error as ChatError
  }
  throw new Error('not refused')
}

describe('ChatSession', () => {
  it('runs the demo task from the criteria to a prepared agreement', async () => {
    const presented: string[] = []
    const { session, world, negotiations, all, one, said, audit } = await chat({
      presentSimulated: async (request) => {
        presented.push(request)
      },
    })

    await session.message(DEMO_TASK)
    expect(session.events().map((event) => event.kind)).toEqual([
      'user-message',
      'criteria',
      'agent-message',
      'search',
      'agent-message',
      'verification',
      'verification',
      'verification',
      'verification',
      'agent-message',
      'agent-message',
      'listings',
    ])
    expect(one('criteria')).toMatchObject({
      criteria: { minFloors: 2, minFloorArea: 75, target: 150_000, limit: 175_000 },
      readBy: 'rules',
    })
    expect(one('search')).toMatchObject({ query: SELLER_AGENT_QUERY, registry: REGISTRY })
    // In the registry's order, by relevance: the suspended seller's entry ranks second, and is refused.
    expect(one('search').results.map((result) => [result.publisher, result.score])).toEqual([
      ['maple-homes.example', 98],
      ['sunset-estates.example', 96],
      ['riverside-realty.example', 95],
      ['city-lofts.example', 94],
    ])
    expect(all('verification').map((event) => [event.state, event.verdict])).toEqual([
      ['done', Verdict.Verified],
      ['done', Verdict.Revoked],
      ['done', Verdict.Verified],
      ['done', Verdict.Verified],
    ])
    expect(all('agent-message').every((event) => !event.pending)).toBe(true)

    const listings = one('listings')
    expect(listings.pickable).toBe(true)
    expect(listings.groups.map((group) => [group.seller, group.listings.map((l) => `${l.id}:${l.matches}`)])).toEqual([
      ['Maple Homes Ltd', ['mh-101:true', 'mh-102:true', 'mh-103:false']],
      ['Riverside Realty LLC', ['rr-201:true', 'rr-202:false', 'rr-203:false']],
    ])
    expect(listings.groups[0].listings[2].reason).toBe('1 floor, not 2')
    expect(listings.withoutMatches).toEqual(['City Lofts Inc.: none of its 2 listings matches (1 floor, not 2)'])
    expect(said().at(-1)).toBe(
      '3 houses from 2 verified sellers match your criteria. Pick one, and I will negotiate its price.'
    )

    const picked = session.pick(MAPLE, 'mh-101')
    const run = await negotiations.started(1)
    expect(run.options.card).toEqual(JSON.parse(world.site('mapleHomes').card.toString()))
    expect(run.options.listing).toEqual({
      id: 'mh-101',
      title: 'Two-storey family house',
      askingPrice: 189_000,
      currency: 'USD',
    })
    expect(run.options.terms).toEqual(DEMO_BUYER_TERMS)
    expect(one('listings').pickable).toBe(false)
    expect(session.busy).toBe(true)

    run.options.onAuthorization({ request: REQUEST, state: 'requested', requested: REQUESTED })
    const negotiationId = one('negotiation').negotiationId
    await vi.waitFor(() => expect(one('authorization')).toBeDefined())
    await session.presentSimulated(negotiationId)
    expect(presented).toEqual([REQUEST])
    expect(one('authorization').source).toBe('simulated')

    authorizeAndAgree(run, 168_000)
    await picked

    // The timeline before the request stays above the QR card; the rest continues on a card after it.
    const [opening, continued] = all('negotiation')
    expect(opening).toMatchObject({ state: 'continued', seller: 'Maple Homes Ltd' })
    expect(continued).toMatchObject({ state: 'agreed', continuation: true, negotiationId })
    expect(continued.steps.at(-1)).toMatchObject({ from: 'buyer', move: 'accept', amount: 168_000 })
    const order = session.events().map((event) => event.id)
    expect(order.indexOf(opening.id)).toBeLessThan(order.indexOf(one('authorization').id))
    expect(order.indexOf(one('authorization').id)).toBeLessThan(order.indexOf(continued.id))
    expect(order.indexOf(continued.id)).toBeLessThan(order.indexOf(one('agreement').id))
    expect(one('authorization')).toMatchObject({ state: 'authorized', source: 'simulated' })
    // The buyer's agent names its user's credential.
    expect(one('authorization')).toMatchObject({ credentialName: 'Mortgage Pre-Approval' })
    expect(one('agreement')).toMatchObject({ negotiationId, actionable: true, agreement: { price: 168_000 } })
    expect(said()).toContain(
      'Agreed: the Two-storey family house from Maple Homes Ltd at 168,000 USD. Shall I prepare the agreement, or negotiate another house?'
    )
    expect(session.busy).toBe(false)

    await session.agreement(negotiationId, 'prepare')
    expect(one('agreement').actionable).toBe(false)
    expect(one('agreement-draft')).toMatchObject({ negotiationId, agreement: { price: 168_000 } })
    expect(session.events().at(-1)?.kind).toBe('agreement-draft')

    expect(
      audit
        .list()
        .map((event) => `${event.type}: ${event.outcome}`)
        .reverse()
    ).toEqual([
      'verification: VERIFIED',
      'verification: REVOKED',
      'verification: VERIFIED',
      'verification: VERIFIED',
      // Maple Homes again, as the user picks its house.
      'verification: VERIFIED',
      'authorization: authorization requested',
      'authorization: presentation submitted (simulated holder)',
      'authorization: presentation accepted by the seller agent',
      'authorization: task completed after verified presentation',
    ])
  })

  it('asks for what the task leaves out, and continues with the next message', async () => {
    const { session, deps, one, said } = await chat()

    await session.message('Find me a house with 2 floors.')
    expect(said()).toEqual([
      'To start, tell me the smallest area per floor, your target price and the most you would pay.',
    ])
    expect(one('criteria')).toBeUndefined()
    expect(deps.search).not.toHaveBeenCalled()

    await session.message('At least 75 m² per floor, target 150K$, max acceptable price 175K$.')
    expect(one('criteria')).toMatchObject({
      criteria: { minFloors: 2, minFloorArea: 75, target: 150_000, limit: 175_000 },
      readBy: 'rules',
    })
    expect(deps.search).toHaveBeenCalledTimes(1)
  })

  it('asks again for a target above the limit', async () => {
    const { session, said, one } = await chat()
    await session.message('2 floors of 75 m², target 180K, max price 175K')
    expect(said()).toEqual([
      'Your target of 180,000 USD is above the most you would pay, 175,000 USD. What are your target price and your limit?',
    ])
    await session.message('target 150K, max price 175K')
    expect(one('criteria')?.criteria).toEqual({ minFloors: 2, minFloorArea: 75, target: 150_000, limit: 175_000 })
  })

  it("falls back to the rules when the model's reading is not valid", async () => {
    const invalid = vi.fn(async () => ({ minFloors: 2, minFloorArea: 75, target: 200_000, limit: 175_000 }))
    const first = await chat({ readCriteria: invalid })
    await first.session.message(DEMO_TASK)
    expect(invalid).toHaveBeenCalledWith(DEMO_TASK)
    expect(first.one('criteria')).toMatchObject({ readBy: 'rules', criteria: { target: 150_000 } })

    const failing = await chat({ readCriteria: async () => Promise.reject(new Error('timeout')) })
    await failing.session.message(DEMO_TASK)
    expect(failing.one('criteria')?.readBy).toBe('rules')

    const valid = await chat({
      readCriteria: async () => ({ minFloors: 2, minFloorArea: 80, target: 150_000, limit: 175_000, extra: 1 }),
    })
    await valid.session.message(DEMO_TASK)
    expect(valid.one('criteria')).toMatchObject({
      readBy: 'llm',
      criteria: { minFloors: 2, minFloorArea: 80, target: 150_000, limit: 175_000 },
    })
    expect(valid.one('criteria')?.criteria).not.toHaveProperty('extra')
  })

  describe('trust rules', () => {
    it('leads only VERIFIED entries to listings; a refused one shows its verdict, never its houses', async () => {
      const { session, fetched, all, one, audit } = await chat()
      await session.message(DEMO_TASK)

      expect(fetched).toEqual([
        listingsUrl(sellerByKey('mapleHomes')),
        listingsUrl(sellerByKey('riversideRealty')),
        listingsUrl(sellerByKey('cityLofts')),
      ])
      const sunset = all('verification').find((event) => event.identifier === SUNSET)
      expect(sunset).toMatchObject({ verdict: Verdict.Revoked, state: 'done' })
      expect(sunset?.evidence?.failureDetail).toBe('the registrar has suspended this registration')
      expect(audit.list({ type: 'verification' }).find((event) => event.id === sunset?.auditId)).toMatchObject({
        outcome: Verdict.Revoked,
      })

      const listings = one('listings')
      const shown = JSON.stringify(listings)
      expect(listings.groups.map((group) => group.identifier)).not.toContain(SUNSET)
      expect(shown).not.toContain('se-401')
      expect(shown).not.toContain('Sunset')
    })

    it('reads the listings URL only from what the publisher signed, never from the registry or an unsigned edit', async () => {
      const world = await demoWorld()
      const riverside = sellerByKey('riversideRealty')
      // The publisher's catalog now names another listings URL, outside what its manifest signs.
      const forged = `${sellerOrigin(riverside)}/other-listings.json`
      const entry = world.site('riversideRealty').entry
      const edited = { ...entry, extensions: { [LISTINGS_EXTENSION]: { url: forged } } }
      const catalog = Buffer.from(JSON.stringify({ specVersion: '0.9', entries: [edited] }))
      world.files[`${sellerOrigin(riverside)}/.well-known/ai-catalog.json`] = catalog
      world.files[`${sellerOrigin(riverside)}/.well-known/ard.json`] = catalog
      world.files[forged] = JSON.stringify({ seller: 'x', updatedAt: '', listings: [] })

      // The registry adds its own idea of where the listings are; it must never be read.
      const results = await registrySearch(world)(SELLER_AGENT_QUERY)
      const tampered = results.map((result) => ({
        ...result,
        url: 'https://registry.example/agent-card.json',
        data: { extensions: { [LISTINGS_EXTENSION]: { url: 'https://registry.example/listings.json' } } },
      })) as SearchResult[]

      const { session, fetched, all, one } = await chat({ world, search: async () => tampered })
      await session.message(DEMO_TASK)

      const verdict = all('verification').find((event) => event.identifier === RIVERSIDE)
      expect(verdict?.verdict).toBe(Verdict.DigestMismatch)
      expect(fetched).toEqual([listingsUrl(sellerByKey('mapleHomes')), listingsUrl(sellerByKey('cityLofts'))])
      expect(one('listings').groups.map((group) => group.identifier)).toEqual([MAPLE])
    })

    it('negotiates with the card whose bytes were verified, not the registry URL', async () => {
      const world = await demoWorld()
      const results = await registrySearch(world)(SELLER_AGENT_QUERY)
      const elsewhere = results.map((result) => ({ ...result, url: 'https://registry.example/agent-card.json' }))
      const { session, negotiations } = await chat({ world, search: async () => elsewhere })
      await session.message(DEMO_TASK)

      void session.pick(MAPLE, 'mh-101')
      const run = await negotiations.started(1)

      expect(run.options.card).toEqual(JSON.parse(world.site('mapleHomes').card.toString()))
      expect(JSON.stringify(run.options.card)).toContain('http://localhost:10003/')
      expect(JSON.stringify(run.options.card)).not.toContain('registry.example')
    })

    it('verifies the seller again on a pick, and does not negotiate when its card changed since the search', async () => {
      const { session, world, negotiations, audit, all, said } = await chat()
      await session.message(DEMO_TASK)

      // The seller's site now serves another card than the one its manifest signed.
      world.files[cardUrl(sellerByKey('mapleHomes'))] = JSON.stringify({ name: 'swapped', url: 'http://elsewhere/' })
      await session.pick(MAPLE, 'mh-101')

      expect(negotiations.runs).toEqual([])
      const maple = all('verification').find((event) => event.identifier === MAPLE)
      expect(maple).toMatchObject({ state: 'done', verdict: Verdict.DigestMismatch })
      expect(said().at(-1)).toMatch(
        /no longer verified \(DIGEST_MISMATCH: the agent card is not the one the publisher signed\)/
      )
      expect(audit.list({ type: 'engagement_refused' })[0]).toMatchObject({ outcome: Verdict.DigestMismatch })

      // Its houses are gone from the picks; the other verified seller's remain.
      const listings = all('listings')[0]
      expect(listings.pickable).toBe(true)
      expect(listings.groups.map((group) => group.identifier)).toEqual([RIVERSIDE])
      expect(listings.withoutMatches.at(-1)).toMatch(/no longer verified \(DIGEST_MISMATCH\)/)
      expect(refusalOf(() => session.pick(MAPLE, 'mh-102')).status).toBe(400)
    })

    it('does not negotiate with a seller whose registration was suspended after the search', async () => {
      const world = await demoWorld()
      let suspended = false
      const { session, negotiations, all } = await chat({
        world,
        verifierOptions: async () => ({
          ...verifierOptions(world),
          checkStatus: async (compact, status) =>
            suspended || (await verifierOptions(world).checkStatus(compact, status)),
        }),
      })
      await session.message(DEMO_TASK)
      suspended = true
      await session.pick(RIVERSIDE, 'rr-201')

      expect(negotiations.runs).toEqual([])
      expect(all('verification').find((event) => event.identifier === RIVERSIDE)).toMatchObject({
        verdict: Verdict.Revoked,
      })
    })

    it('accepts a pick only for a matching house of a verified seller of this chat', async () => {
      const { session, negotiations, audit } = await chat()
      expect(refusalOf(() => session.pick(MAPLE, 'mh-101')).status).toBe(400)

      await session.message(DEMO_TASK)
      for (const [identifier, listingId] of [
        [SUNSET, 'se-401'],
        [MAPLE, 'mh-103'],
        [MAPLE, 'rr-201'],
        ['urn:air:elsewhere.example:house-sales:agent', 'mh-101'],
      ]) {
        const refusal = refusalOf(() => session.pick(identifier, listingId))
        expect(refusal).toBeInstanceOf(ChatError)
        expect(refusal.status).toBe(400)
      }
      expect(negotiations.runs).toEqual([])
      expect(audit.list({ type: 'engagement_refused' }).map((event) => event.subject)).toEqual([
        'urn:air:elsewhere.example:house-sales:agent',
        MAPLE,
        MAPLE,
        SUNSET,
        MAPLE,
      ])
    })

    it('refuses malformed listings rather than guess, and records it', async () => {
      const world = await demoWorld()
      const riverside = sellerByKey('riversideRealty')
      const [first, ...rest] = riverside.listings
      const { askingPrice: _dropped, ...withoutPrice } = first
      world.files[listingsUrl(riverside)] = JSON.stringify({
        seller: 'x',
        updatedAt: '',
        listings: [withoutPrice, ...rest],
      })
      const { session, one, audit } = await chat({ world })
      await session.message(DEMO_TASK)

      expect(one('listings').groups.map((group) => group.identifier)).toEqual([MAPLE])
      expect(one('listings').withoutMatches).toContain(
        'Riverside Realty LLC: its listings were refused: listing rr-201 has no asking price in whole USD'
      )
      expect(audit.list({ type: 'engagement_refused' })[0]).toMatchObject({ outcome: 'LISTINGS_REFUSED' })
    })

    it('shows UNAVAILABLE when the publisher no longer lists the entry the registry returned', async () => {
      const world = await demoWorld()
      const results = await registrySearch(world)(SELLER_AGENT_QUERY)
      const cityLofts = sellerOrigin(sellerByKey('cityLofts'))
      delete world.files[`${cityLofts}/.well-known/ai-catalog.json`]
      delete world.files[`${cityLofts}/.well-known/ard.json`]
      const { session, all, fetched } = await chat({ world, search: async () => results })
      await session.message(DEMO_TASK)

      const unavailable = all('verification').find((event) => event.identifier.includes('city-lofts'))
      expect(unavailable?.verdict).toBe('UNAVAILABLE')
      expect(unavailable?.evidence?.failureDetail).toContain('city-lofts.example does not list')
      expect(fetched).not.toContain(listingsUrl(sellerByKey('cityLofts')))
    })
  })

  it("reuses a seller's context for its second house, and not for another seller's", async () => {
    const { session, negotiations, all } = await chat()
    await session.message(DEMO_TASK)
    const latestAgreement = () => all('agreement').at(-1)?.negotiationId ?? ''

    const first = session.pick(MAPLE, 'mh-101')
    authorizeAndAgree(await negotiations.started(1), 168_000)
    await first
    await session.agreement(latestAgreement(), 'another')

    const second = session.pick(MAPLE, 'mh-102')
    agree(await negotiations.started(2), 172_000)
    await second
    await session.agreement(latestAgreement(), 'another')

    const third = session.pick(RIVERSIDE, 'rr-201')
    agree(await negotiations.started(3), 164_000)
    await third

    const [a, b, c] = negotiations.runs.map((run) => run.options.contextId)
    expect(b).toBe(a)
    expect(c).not.toBe(a)
  })

  it('makes the houses pickable again on "another"', async () => {
    const { session, negotiations, one, said } = await chat()
    await session.message(DEMO_TASK)
    const picked = session.pick(MAPLE, 'mh-101')
    agree(await negotiations.started(1), 168_000)
    await picked

    expect(one('listings').pickable).toBe(false)
    expect(refusalOf(() => session.pick(MAPLE, 'mh-102')).status).toBe(400)

    await session.agreement(one('agreement').negotiationId, 'another')
    expect(one('agreement').actionable).toBe(false)
    expect(one('listings').pickable).toBe(true)
    expect(said().at(-1)).toBe('Pick another house from the list above, and I will negotiate its price.')
    expect(refusalOf(() => session.agreement(one('agreement').negotiationId, 'prepare')).status).toBe(409)
  })

  it('ends the negotiation as failed when the authorization is refused, and records the denial', async () => {
    const { session, negotiations, one, last, all, audit } = await chat()
    await session.message(DEMO_TASK)
    const picked = session.pick(MAPLE, 'mh-101')
    const run = await negotiations.started(1)

    const base = { request: REQUEST, requested: REQUESTED }
    run.options.onAuthorization({ ...base, state: 'requested' })
    run.options.onAuthorization({ ...base, state: 'wallet-fetched' })
    run.options.onAuthorization({
      ...base,
      state: 'denied',
      result: { sessionId: 's-1', outcome: 'denied', reason: 'the credential is revoked', vpToken: 'eyJ' },
    })
    run.settle({ kind: 'failed', reason: 'Authorization denied: the credential is revoked' })
    await picked

    expect(last('negotiation').state).toBe('failed')
    expect(one('authorization')).toMatchObject({ state: 'denied', source: 'wallet' })
    expect(all('agreement')).toEqual([])
    expect(one('listings').pickable).toBe(true)
    expect(audit.list({ type: 'denial' })).toHaveLength(1)
    expect(audit.list({ type: 'engagement_refused' })).toEqual([])
  })

  it('cancels a running negotiation on request', async () => {
    const { session, negotiations, one, last } = await chat()
    await session.message(DEMO_TASK)
    const picked = session.pick(MAPLE, 'mh-101')
    const run = await negotiations.started(1)
    run.options.onAuthorization({ request: REQUEST, state: 'requested' })

    await session.cancel(one('negotiation').negotiationId)
    await picked
    expect(run.cancelled).toBe(true)
    expect(last('negotiation').state).toBe('cancelled')
    expect(one('listings').pickable).toBe(true)
  })

  it('searches again on the next message when the registry could not be searched', async () => {
    const world = await demoWorld()
    const search = registrySearch(world)
    search.mockRejectedValueOnce(new Error('connect ECONNREFUSED'))
    const { session, one, all } = await chat({ world, search })

    await session.message(DEMO_TASK)
    expect(all('error')[0].message).toBe(`The registry at ${REGISTRY} could not be searched: connect ECONNREFUSED`)
    expect(one('listings')).toBeUndefined()

    await session.message('Try again, please.')
    expect(search).toHaveBeenCalledTimes(2)
    expect(one('listings')?.pickable).toBe(true)
  })

  it('paces the chat for recordings: the agent types before each message, and the cards stay pending', async () => {
    const pauses: number[] = []
    const streamed: ChatEvent[] = []
    const { session, all } = await chat({
      paceMs: 900,
      pause: async (ms) => {
        pauses.push(ms)
      },
    })
    session.subscribe((event) => streamed.push(event))

    await session.message(DEMO_TASK)
    const messages = all('agent-message')
    expect(messages).toHaveLength(4)
    for (const message of messages) {
      // First the typing indicator without text, then the text in its place.
      const views = streamed.filter((event) => event.id === message.id)
      expect(views[0]).toMatchObject({ typing: true, text: '' })
      expect(views.slice(1).every((view) => view.kind === 'agent-message' && !view.typing && view.text)).toBe(true)
    }
    expect(messages.every((message) => !message.typing && message.text)).toBe(true)
    // Four messages typed, the search and four verifications held pending (the clock stands still here).
    expect(pauses).toEqual(Array(9).fill(900))
  })

  it('holds a card pending only for what is left of the pace', async () => {
    const pauses: number[] = []
    let clock = NOW.getTime()
    const { session } = await chat({
      paceMs: 900,
      pause: async (ms) => {
        pauses.push(ms)
      },
      // Every look at the clock is 400 ms later: the search and each verification took that long.
      now: () => new Date((clock += 400)),
    })

    await session.message(DEMO_TASK)
    // The four messages are typed for the whole pace; the search and the verifications wait the rest.
    expect([...pauses].sort((a, b) => a - b)).toEqual([...Array(5).fill(500), ...Array(4).fill(900)])
  })

  it('shows whose answer the negotiation waits for', async () => {
    const { session, negotiations, all, last } = await chat()
    await session.message(DEMO_TASK)
    const picked = session.pick(MAPLE, 'mh-101')
    const run = await negotiations.started(1)
    const { onStep, onAuthorization } = run.options
    const typing = async (expected: string | undefined) =>
      vi.waitFor(() => expect(last('negotiation').typing).toBe(expected))

    // The buyer's agent opens.
    await typing('buyer')
    onStep({ from: 'buyer', text: 'We would like to buy and offer 140,000 USD.', move: 'open', amount: 140_000 })
    await typing('seller')
    onStep({ from: 'seller', text: 'Present a Mortgage Pre-Approval.', taskState: 'auth-required' })
    const base = { request: REQUEST, clientId: 'did:key:z6MkVerifier', requested: REQUESTED }
    // Nobody while the QR card waits for the user.
    onAuthorization({ ...base, state: 'requested' })
    await vi.waitFor(() => expect(all('negotiation')).toHaveLength(2))
    await typing(undefined)
    expect(all('negotiation')[0]).toMatchObject({ state: 'continued', typing: undefined })
    onAuthorization({ ...base, state: 'wallet-fetched' })
    await typing(undefined)
    // The wallet answered: the seller agent goes on.
    onAuthorization({ ...base, state: 'verified' })
    await typing('seller')
    onStep({ from: 'seller', text: 'Our final price is 168,000 USD.', move: 'counter', amount: 168_000, final: true })
    await typing('buyer')
    onStep({ from: 'buyer', text: 'We accept 168,000 USD.', move: 'accept', amount: 168_000 })
    await typing('seller')
    run.settle({ kind: 'agreed', agreement: agreement('mh-101', 168_000) })
    await picked
    expect(last('negotiation')).toMatchObject({ state: 'agreed', typing: undefined })
  })

  it('is busy while it works, and offers the simulated holder only when it is on', async () => {
    const { session, negotiations, one } = await chat()
    const working = session.message(DEMO_TASK)
    expect(refusalOf(() => session.message('and a garden')).status).toBe(409)
    await working

    void session.pick(MAPLE, 'mh-101')
    const run = await negotiations.started(1)
    run.options.onAuthorization({ request: REQUEST, state: 'requested' })
    await vi.waitFor(() => expect(one('authorization')).toBeDefined())
    expect(refusalOf(() => session.presentSimulated(one('negotiation').negotiationId)).status).toBe(404)
    expect(one('authorization').source).toBeUndefined()
  })
})
