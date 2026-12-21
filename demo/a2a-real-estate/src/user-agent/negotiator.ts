/**
 * The buyer's side of one price negotiation with a seller agent, over one A2A task (the protocol is
 * in src/shared/negotiation.ts).
 *
 *  - opens the task with an `open` move at the buyer's opening offer;
 *  - on `auth-required`, reports the OID4VP request under the extension's key and keeps the stream
 *    open while someone presents: the person from Heka Wallet, or the `present` hook;
 *  - answers each counter with `buyerRespond`: an `offer` or an `accept` on the same task, or
 *    `tasks/cancel` when it walks away;
 *  - on `completed`, reads the agreement artifact.
 *
 * The numbers come from the buyer's terms and the seller's counters only; nothing here is phrased
 * by a language model.
 */

import { randomUUID } from 'node:crypto'

import { AgentCard, Message, Role, SendMessageRequest } from '@a2a-js/sdk'

import { NO_PRESENTATION_IN_TIME } from '../shared/authorization-result'
import { dataPart, dataPartValues, partsToText, stateName, textPart } from '../shared/a2a'
import { Listing } from '../shared/listings'
import {
  AGREEMENT_ARTIFACT,
  Agreement,
  BuyerTerms,
  buyerRespond,
  NEGOTIATION_MEDIA_TYPE,
  NegotiationMove,
  parseMove,
} from '../shared/negotiation'
import {
  AUTHORIZATION_PROGRESS_KEY,
  AuthorizationProgressMetadata,
  IN_TASK_OID4VP_EXTENSION_URI,
  InTaskOpenId4VpAuthorizationResult,
  InTaskOpenId4VpMessageMetadata,
  InTaskOpenId4VpRequested,
} from '../shared/oid4vp-extension'
import { pause } from '../shared/pace'
import { a2aClient, A2ANegotiationClient } from './a2a-client'
import { AuthorizationEvent, NegotiationStep } from './chat/events'

export type AuthorizationState = AuthorizationEvent['state']

/** The seller agent's authorization request and how far it has got, as the agent reports it. */
export interface AuthorizationUpdate {
  /** The openid4vp:// request, as the extension carries it; what a QR code encodes. */
  request: string
  clientId?: string
  state: AuthorizationState
  expiresAt?: string
  requested?: InTaskOpenId4VpRequested
  /** The relying party's result, once it reported one. */
  result?: InTaskOpenId4VpAuthorizationResult
}

export type NegotiationOutcome =
  | { kind: 'agreed'; agreement: Agreement }
  | { kind: 'no-deal'; reason: string }
  | { kind: 'failed'; reason: string }
  | { kind: 'cancelled' }

export interface A2ATask {
  taskId: string
  contextId: string
}

export interface NegotiateOptions {
  /** The verified agent card: the client connects to what it names. */
  card: AgentCard
  listing: Pick<Listing, 'id' | 'title' | 'askingPrice' | 'currency'>
  terms: BuyerTerms
  /** The A2A context: a seller agent authorizes a context once, so a later task in it is not asked again. */
  contextId: string
  /** Presents the credential when the seller agent asks; without it, the request waits for a person. */
  present?: (request: string) => Promise<void>
  onStep(step: NegotiationStep): void
  onAuthorization(update: AuthorizationUpdate): void
  /** The seller agent's task and context, from the first event of the stream. */
  onTask?(task: A2ATask): void
  onOutcome?(outcome: NegotiationOutcome): void
  client?: (card: AgentCard) => Promise<A2ANegotiationClient>
  /** A bound on the exchange, well above the rounds any listing takes. */
  maxTurns?: number
  /**
   * Milliseconds to wait before answering each counter, so that people watching (a recording) can
   * follow the exchange row by row. 0 by default; the moves are the same either way.
   */
  paceMs?: number
}

export interface NegotiationRun {
  outcome: Promise<NegotiationOutcome>
  /** `tasks/cancel` on the running task; the outcome then settles as cancelled. */
  cancel(): Promise<void>
}

type Counter = Extract<NegotiationMove, { move: 'counter' }>

/** How one turn's stream ended, and what it carried. */
interface TurnEnd {
  state: string
  text: string
  counter?: Counter
  agreement?: Agreement
}

const SESSION_STATES: Record<string, AuthorizationState> = {
  RequestCreated: 'requested',
  RequestUriRetrieved: 'wallet-fetched',
  ResponseVerified: 'verified',
}

const SETTLED: AuthorizationState[] = ['authorized', 'denied', 'expired', 'failed']

const usd = (amount: number) => `${amount.toLocaleString('en-US')} USD`

/** A buyer turn: a text for people and the move for the agent; follow-ups name the task. */
export function buyerTurn(move: NegotiationMove, text: string, task: A2ATask): SendMessageRequest {
  const message: Message = {
    messageId: randomUUID(),
    contextId: task.contextId,
    taskId: task.taskId,
    role: Role.ROLE_USER,
    parts: [textPart(text), dataPart(move, NEGOTIATION_MEDIA_TYPE)],
    metadata: undefined,
    extensions: [IN_TASK_OID4VP_EXTENSION_URI],
    referenceTaskIds: [],
  }
  return { tenant: '', message, configuration: undefined, metadata: undefined }
}

/** A raise in words, as a buyer's agent would put it; the numbers are the move's. */
export function raiseText(raise: number, amount: number): string {
  if (raise === 1) return `That is above my client's budget. We can offer ${usd(amount)}.`
  if (raise === 2) return `We are getting closer. My client can go up to ${usd(amount)}.`
  return `My client can stretch to ${usd(amount)}.`
}

export function negotiate(options: NegotiateOptions): NegotiationRun {
  const maxTurns = options.maxTurns ?? 20
  const task: A2ATask = { taskId: '', contextId: options.contextId }
  let client: A2ANegotiationClient | undefined
  let cancelRequested = false
  let authorization: AuthorizationUpdate | undefined

  const report = (update: AuthorizationUpdate) => {
    authorization = update
    options.onAuthorization({ ...update })
  }

  const cancelTask = async () => {
    if (!client || !task.taskId) return
    await client.cancelTask({ tenant: '', id: task.taskId, metadata: undefined })
  }

  async function streamTurn(request: SendMessageRequest): Promise<TurnEnd> {
    let end: TurnEnd = { state: 'unknown', text: '' }
    for await (const response of (client as A2ANegotiationClient).sendMessageStream(request)) {
      const payload = response.payload
      if (payload?.$case === 'task') {
        const known = task.taskId === payload.value.id && task.contextId === payload.value.contextId
        task.taskId = payload.value.id
        task.contextId = payload.value.contextId
        if (!known) options.onTask?.({ ...task })
        // A cancel that came before the task had an id is sent now that it has one.
        if (cancelRequested) await cancelTask()
        continue
      }
      if (payload?.$case === 'artifactUpdate') {
        const artifact = payload.value.artifact
        if (artifact?.name === AGREEMENT_ARTIFACT) {
          end.agreement = dataPartValues(artifact.parts, 'application/json')[0] as Agreement | undefined
        }
        continue
      }
      if (payload?.$case !== 'statusUpdate') continue

      const status = payload.value.status
      const state = stateName(status?.state)
      const text = partsToText(status?.message?.parts)
      end = { ...end, state, text }

      const metadata = status?.message?.metadata
      const progress = metadata?.[AUTHORIZATION_PROGRESS_KEY] as AuthorizationProgressMetadata | undefined
      const sessionStatus = progress?.authorizationStatus
      const result = progress?.authorizationResult
      const current = authorization
      const open = current !== undefined && !SETTLED.includes(current.state)

      if (state === 'auth-required') {
        const extension = metadata?.[IN_TASK_OID4VP_EXTENSION_URI] as InTaskOpenId4VpMessageMetadata | undefined
        const request = extension?.authorizationRequest
        if (!request?.request_uri) throw new Error('the seller agent asked for an authorization without a request')
        options.onStep({ from: 'seller', text, taskState: state })
        report({
          request: request.request_uri,
          clientId: request.client_id,
          state: sessionStatus ? (SESSION_STATES[sessionStatus.state] ?? 'requested') : 'requested',
          expiresAt: sessionStatus?.expiresAt,
          requested: sessionStatus?.requested,
        })
        if (options.present) await options.present(request.request_uri)
        continue
      }

      if (state === 'working' && sessionStatus) {
        // The wallet's progress belongs to the QR card, not to the timeline.
        if (open) report({ ...current, state: SESSION_STATES[sessionStatus.state] ?? current.state })
        continue
      }

      if (open) {
        if (state === 'failed' || state === 'rejected') {
          // Denied or expired only with the agent's result; without one the agent failed, and nobody refused anything.
          const settled: AuthorizationState = !result
            ? 'failed'
            : result.reason === NO_PRESENTATION_IN_TIME
              ? 'expired'
              : 'denied'
          report({ ...current, state: settled, result })
        } else if (state === 'working' || state === 'input-required' || state === 'completed') {
          // The seller agent negotiates only once it accepted the presentation, so a task that moves
          // on from the authorization was authorized; the result with the disclosed claims comes with
          // the completion.
          report({ ...current, state: 'authorized', result })
        }
      } else if (current && state === 'completed' && result) {
        report({ ...current, result })
      }

      if (state === 'input-required') {
        const move = parseMove(dataPartValues(status?.message?.parts, NEGOTIATION_MEDIA_TYPE)[0])
        end.counter = move?.move === 'counter' ? move : undefined
        options.onStep(
          end.counter
            ? {
                from: 'seller',
                text,
                move: 'counter',
                amount: end.counter.amount,
                final: end.counter.final,
                taskState: state,
              }
            : { from: 'seller', text, taskState: state }
        )
        continue
      }
      if (state === 'completed') {
        options.onStep({ from: 'seller', text, amount: end.agreement?.price, taskState: state })
        continue
      }
      // A cancellation is the buyer's own doing; the timeline says so through the outcome.
      if (state !== 'canceled' && text) options.onStep({ from: 'seller', text, taskState: state })
    }
    return end
  }

  async function run(): Promise<NegotiationOutcome> {
    const { listing, terms } = options
    let offer = Math.min(terms.opening, terms.limit)
    const opening = `Hello! My client would like to buy the ${listing.title} (${listing.id}) and offers ${usd(offer)}.`
    let raises = 0
    let request = buyerTurn({ move: 'open', listingId: listing.id, amount: offer, currency: 'USD' }, opening, task)

    try {
      client = await (options.client ?? a2aClient)(options.card)
      options.onStep({ from: 'buyer', text: opening, move: 'open', amount: offer })

      for (let turn = 0; turn < maxTurns; turn++) {
        if (cancelRequested) return { kind: 'cancelled' }
        const end = await streamTurn(request)
        if (cancelRequested || end.state === 'canceled') return { kind: 'cancelled' }
        if (end.state === 'completed') {
          if (!end.agreement) return { kind: 'failed', reason: 'the task completed without an agreement' }
          return { kind: 'agreed', agreement: end.agreement }
        }
        if (end.state !== 'input-required' || !end.counter) {
          return { kind: 'failed', reason: end.text || `the task ended ${end.state}` }
        }

        if (options.paceMs) {
          await pause(options.paceMs)
          if (cancelRequested) return { kind: 'cancelled' }
        }
        const decision = buyerRespond(terms, offer, end.counter)
        if (decision.kind === 'walk-away') {
          options.onStep({ from: 'buyer', text: `Walks away: ${decision.reason}.`, move: 'walk-away' })
          await cancelTask()
          return { kind: 'no-deal', reason: decision.reason }
        }
        if (decision.kind === 'offer') offer = decision.amount
        const text =
          decision.kind === 'accept'
            ? `That works for my client. We accept ${usd(decision.amount)}.`
            : raiseText(++raises, offer)
        options.onStep({ from: 'buyer', text, move: decision.kind, amount: decision.amount })
        request = buyerTurn({ move: decision.kind, amount: decision.amount, currency: 'USD' }, text, task)
      }
      await cancelTask()
      return { kind: 'failed', reason: `no agreement within ${maxTurns} turns` }
    } catch (error) {
      if (cancelRequested) return { kind: 'cancelled' }
      // Do not leave the seller agent waiting out its timeout for a buyer that is gone.
      await cancelTask().catch(() => undefined)
      return { kind: 'failed', reason: (error as Error).message }
    }
  }

  const outcome = run().then((settled) => {
    // A task that ended while the QR card still waited leaves the card with nobody deciding.
    if (authorization && !SETTLED.includes(authorization.state)) report({ ...authorization, state: 'failed' })
    options.onOutcome?.(settled)
    return settled
  })

  return {
    outcome,
    async cancel() {
      cancelRequested = true
      await cancelTask()
    },
  }
}
