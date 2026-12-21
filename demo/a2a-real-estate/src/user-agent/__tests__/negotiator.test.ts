import { AgentCard, Part, SendMessageRequest, StreamResponse, Task, TaskState } from '@a2a-js/sdk'
import { describe, expect, it } from 'vitest'

import { sellerTerms } from '../../seller-agent/terms'
import { agentMessage, dataPart, dataPartValues, statusUpdate } from '../../shared/a2a'
import { NO_PRESENTATION_IN_TIME } from '../../shared/authorization-result'
import { sellerByKey } from '../../shared/cast'
import {
  AGREEMENT_ARTIFACT,
  Agreement,
  DEMO_BUYER_TERMS,
  NEGOTIATION_MEDIA_TYPE,
  NegotiationMove,
  openingPosition,
  parseMove,
  SellerPosition,
  sellerRespond,
  SellerTerms,
  simulateNegotiation,
} from '../../shared/negotiation'
import {
  AUTHORIZATION_PROGRESS_KEY,
  AuthorizationProgressMetadata,
  IN_TASK_OID4VP_EXTENSION_URI,
  InTaskOpenId4VpAuthorizationResult,
} from '../../shared/oid4vp-extension'
import { NegotiationStep } from '../chat/events'
import { A2ANegotiationClient } from '../a2a-client'
import { AuthorizationUpdate, negotiate, NegotiateOptions, raiseText } from '../negotiator'

const REQUEST = 'openid4vp://?client_id=did%3Akey%3Az6MkVerifier&request_uri=http%3A%2F%2Flocalhost%3A3100%2Fr%2F1'
const REQUESTED = { purpose: 'Show a pre-approved mortgage', credentialType: 'urn:heka:mortgage', claims: ['lender'] }
const CARD = { name: 'Maple Homes sales agent' } as AgentCard
const MAPLE_HOMES = sellerByKey('mapleHomes')

type Authorization = 'present' | 'deny' | 'expire' | 'wait'

/**
 * A seller agent as its client sees it: the stream of one turn, with the seller's real strategy.
 * The first task in a context asks for the pre-approval; how that ends is the test's choice.
 */
class FakeSeller implements A2ANegotiationClient {
  public readonly sent: NegotiationMove[] = []
  public readonly contexts: string[] = []
  public readonly cancelled: string[] = []
  private readonly authorized = new Set<string>()
  private readonly positions = new Map<string, SellerPosition>()
  /** As the seller agent does, the task that ran the authorization reports it with the completion. */
  private readonly results = new Map<string, InTaskOpenId4VpAuthorizationResult>()
  private tasks = 0
  private release: (() => void) | undefined

  public constructor(
    private readonly listingId: string,
    private readonly terms: SellerTerms,
    private readonly authorization: Authorization = 'present'
  ) {}

  public async *sendMessageStream(params: SendMessageRequest): AsyncGenerator<StreamResponse, void, undefined> {
    const message = params.message!
    const move = parseMove(dataPartValues(message.parts, NEGOTIATION_MEDIA_TYPE)[0])!
    this.sent.push(move)
    this.contexts.push(message.contextId)
    const taskId = message.taskId || `task-${++this.tasks}`
    const contextId = message.contextId || 'ctx-new'
    const task: Task = {
      id: taskId,
      contextId,
      status: undefined,
      artifacts: [],
      history: [],
      metadata: undefined,
    }
    const status = (state: TaskState, text: string, metadata?: Record<string, unknown>, parts: Part[] = []) => ({
      payload: {
        $case: 'statusUpdate' as const,
        value: statusUpdate(taskId, contextId, state, agentMessage(taskId, contextId, text, { metadata, parts })),
      },
    })
    const progress = (value: AuthorizationProgressMetadata) => ({ [AUTHORIZATION_PROGRESS_KEY]: value })
    const sessionStatus = (state: string) => ({
      sessionId: 'session-1',
      state,
      expiresAt: '2026-12-20T12:03:00Z',
      requested: REQUESTED,
    })
    yield { payload: { $case: 'task', value: task } }

    let position = this.positions.get(taskId) ?? openingPosition(this.terms)
    if (move.move === 'open') {
      yield status(TaskState.TASK_STATE_WORKING, `${this.listingId} is listed at ${this.terms.askingPrice} USD.`)
      if (!this.authorized.has(contextId)) {
        yield status(TaskState.TASK_STATE_AUTH_REQUIRED, 'Present a Mortgage Pre-Approval to negotiate the price.', {
          [IN_TASK_OID4VP_EXTENSION_URI]: {
            authorizationRequest: { client_id: 'did:key:verifier', request_uri: REQUEST },
          },
          ...progress({ authorizationStatus: sessionStatus('RequestCreated') }),
        })
        if (this.authorization === 'wait') {
          await new Promise<void>((resolve) => (this.release = resolve))
          yield status(TaskState.TASK_STATE_CANCELED, '')
          return
        }
        if (this.authorization === 'expire') {
          const result = { sessionId: 'session-1', outcome: 'denied' as const, reason: NO_PRESENTATION_IN_TIME }
          yield status(TaskState.TASK_STATE_FAILED, `Authorization denied: ${NO_PRESENTATION_IN_TIME}`, {
            ...progress({ authorizationResult: result }),
          })
          return
        }
        yield status(TaskState.TASK_STATE_WORKING, 'The wallet fetched the request.', {
          ...progress({ authorizationStatus: sessionStatus('RequestUriRetrieved') }),
        })
        yield status(TaskState.TASK_STATE_WORKING, 'Presentation verified; checking the pre-approval.', {
          ...progress({ authorizationStatus: sessionStatus('ResponseVerified') }),
        })
        if (this.authorization === 'deny') {
          const result = { sessionId: 'session-1', outcome: 'denied' as const, reason: 'the credential is revoked' }
          yield status(TaskState.TASK_STATE_FAILED, 'Authorization denied: the credential is revoked', {
            ...progress({ authorizationResult: result }),
          })
          return
        }
        this.authorized.add(contextId)
        this.results.set(taskId, {
          sessionId: 'session-1',
          outcome: 'authorized',
          claims: { lender: 'Harbor Bank' },
          vpToken: 'eyJ.presentation',
        })
        yield status(TaskState.TASK_STATE_WORKING, 'Mortgage pre-approval from Harbor Bank accepted.')
      }
    }

    const decision =
      move.move === 'accept'
        ? ({ kind: 'deal', price: move.amount } as const)
        : sellerRespond(this.terms, position, move.amount)
    if (decision.kind === 'deal') {
      const agreement: Agreement = {
        listingId: this.listingId,
        title: 'Two-storey family house',
        price: decision.price,
        currency: 'USD',
        seller: 'Maple Homes Ltd',
        lender: 'Harbor Bank',
        agreedAt: '2026-12-20T12:05:00Z',
      }
      yield {
        payload: {
          $case: 'artifactUpdate',
          value: {
            taskId,
            contextId,
            artifact: {
              artifactId: 'a-1',
              name: AGREEMENT_ARTIFACT,
              description: '',
              parts: [dataPart(agreement)],
              metadata: undefined,
              extensions: [],
            },
            append: false,
            lastChunk: true,
            metadata: undefined,
          },
        },
      }
      const authorizationResult = this.results.get(taskId)
      yield status(
        TaskState.TASK_STATE_COMPLETED,
        `Agreed at ${decision.price} USD.`,
        authorizationResult ? progress({ authorizationResult }) : undefined
      )
      return
    }
    position = { counter: decision.amount, round: decision.round }
    this.positions.set(taskId, position)
    const counter: NegotiationMove = {
      move: 'counter',
      listingId: this.listingId,
      amount: decision.amount,
      currency: 'USD',
      round: decision.round,
      final: decision.final,
    }
    yield status(TaskState.TASK_STATE_INPUT_REQUIRED, `We can do ${decision.amount} USD.`, undefined, [
      dataPart(counter, NEGOTIATION_MEDIA_TYPE),
    ])
  }

  public async cancelTask(params: { id: string }): Promise<Task> {
    this.cancelled.push(params.id)
    this.release?.()
    return { id: params.id, contextId: '', status: undefined, artifacts: [], history: [], metadata: undefined }
  }
}

function run(seller: FakeSeller, overrides: Partial<NegotiateOptions> = {}) {
  const steps: NegotiationStep[] = []
  const authorizations: AuthorizationUpdate[] = []
  const negotiation = negotiate({
    card: CARD,
    listing: MAPLE_HOMES.listings[0],
    terms: DEMO_BUYER_TERMS,
    contextId: 'ctx-1',
    onStep: (step) => steps.push(step),
    onAuthorization: (update) => authorizations.push(update),
    client: async () => seller,
    ...overrides,
  })
  return { negotiation, steps, authorizations }
}

const mh101 = sellerTerms(MAPLE_HOMES, 'mh-101')!.terms

describe('negotiate', () => {
  it('answers each counter with the buyer strategy and reads the agreement from the artifact', async () => {
    const seller = new FakeSeller('mh-101', mh101)
    const { negotiation, steps } = run(seller)
    const outcome = await negotiation.outcome

    // The same exchange the two strategies arrive at offline.
    const expected = simulateNegotiation(mh101, DEMO_BUYER_TERMS)
    expect(expected).toMatchObject({ outcome: 'deal', price: 168_000 })
    expect(seller.sent.map((move) => `${move.move} ${move.amount}`)).toEqual([
      'open 140000',
      'offer 148000',
      'offer 156000',
      'accept 168000',
    ])
    expect(outcome).toEqual({
      kind: 'agreed',
      agreement: expect.objectContaining({ price: 168_000, listingId: 'mh-101' }),
    })

    // What the timeline says for the buyer's agent, in a person's words; the numbers are the moves'.
    expect(steps.filter((step) => step.from === 'buyer').map((step) => step.text)).toEqual([
      'Hello! My client would like to buy the Two-storey family house (mh-101) and offers 140,000 USD.',
      "That is above my client's budget. We can offer 148,000 USD.",
      'We are getting closer. My client can go up to 156,000 USD.',
      'That works for my client. We accept 168,000 USD.',
    ])
    expect(raiseText(3, 164_000)).toBe('My client can stretch to 164,000 USD.')

    // The open carries the chat's context; follow-ups name the seller's task.
    expect(seller.contexts).toEqual(['ctx-1', 'ctx-1', 'ctx-1', 'ctx-1'])
    const counters = steps.filter((step) => step.move === 'counter')
    expect(counters.map((step) => [step.amount, step.final])).toEqual([
      [182_000, false],
      [175_000, false],
      [168_000, true],
    ])
    expect(steps[0]).toMatchObject({ from: 'buyer', move: 'open', amount: 140_000 })
    expect(steps.at(-1)).toMatchObject({ from: 'seller', taskState: 'completed', amount: 168_000 })
  })

  it('waits the pace before each answer, and reaches the same deal', async () => {
    const seller = new FakeSeller('mh-101', mh101)
    const at: Array<{ step: NegotiationStep; time: number }> = []
    const { negotiation } = run(seller, { paceMs: 40, onStep: (step) => at.push({ step, time: Date.now() }) })
    const outcome = await negotiation.outcome

    expect(outcome).toMatchObject({ kind: 'agreed', agreement: { price: 168_000 } })
    const answers = at.filter(({ step }) => step.move === 'offer' || step.move === 'accept')
    expect(answers).toHaveLength(3)
    for (const answer of answers) {
      const counter = at[at.indexOf(answer) - 1]
      expect(counter.step.move).toBe('counter')
      expect(answer.time - counter.time).toBeGreaterThanOrEqual(35)
    }
  })

  it('follows the QR request from requested to authorized, with the result on completion', async () => {
    const presented: string[] = []
    const { negotiation, authorizations, steps } = run(new FakeSeller('mh-101', mh101), {
      present: async (request) => {
        presented.push(request)
      },
    })
    await negotiation.outcome

    expect(presented).toEqual([REQUEST])
    expect(authorizations.map((update) => update.state)).toEqual([
      'requested',
      'wallet-fetched',
      'verified',
      'authorized',
      'authorized',
    ])
    expect(authorizations[0]).toMatchObject({
      request: REQUEST,
      clientId: 'did:key:verifier',
      expiresAt: '2026-12-20T12:03:00Z',
      requested: REQUESTED,
    })
    expect(authorizations.at(-1)?.result).toMatchObject({ outcome: 'authorized', claims: { lender: 'Harbor Bank' } })
    // The wallet's progress is the QR card's, not the timeline's.
    expect(steps.some((step) => step.text.includes('wallet fetched'))).toBe(false)
  })

  it('negotiates at once in a context the seller authorized before', async () => {
    const seller = new FakeSeller('mh-101', mh101)
    await run(seller).negotiation.outcome
    const second = run(seller)
    await second.negotiation.outcome

    expect(second.authorizations).toEqual([])
    expect(seller.contexts.at(-1)).toBe('ctx-1')
  })

  it('ends as failed with a denied authorization when the presentation is refused', async () => {
    const { negotiation, authorizations } = run(new FakeSeller('mh-101', mh101, 'deny'))
    const outcome = await negotiation.outcome

    expect(outcome).toEqual({ kind: 'failed', reason: 'Authorization denied: the credential is revoked' })
    expect(authorizations.at(-1)).toMatchObject({
      state: 'denied',
      result: { outcome: 'denied', reason: 'the credential is revoked' },
    })
  })

  it('reports an expired request when nobody presented in time', async () => {
    const { negotiation, authorizations } = run(new FakeSeller('mh-101', mh101, 'expire'))
    expect((await negotiation.outcome).kind).toBe('failed')
    expect(authorizations.at(-1)?.state).toBe('expired')
  })

  it('cancels the task while the request waits, and settles the QR card without a decision', async () => {
    const seller = new FakeSeller('mh-101', mh101, 'wait')
    const { negotiation, authorizations } = run(seller)
    while (!authorizations.length) await new Promise((resolve) => setTimeout(resolve, 0))
    await negotiation.cancel()

    expect(await negotiation.outcome).toEqual({ kind: 'cancelled' })
    expect(seller.cancelled).toEqual(['task-1'])
    expect(authorizations.at(-1)?.state).toBe('failed')
  })

  it('walks away with tasks/cancel when the final counter is above the limit', async () => {
    const seller = new FakeSeller('mh-101', { askingPrice: 199_000, floor: 181_000, step: 9_000 })
    const { negotiation, steps } = run(seller)
    const outcome = await negotiation.outcome

    expect(outcome).toEqual({ kind: 'no-deal', reason: "the seller's final price 181000 is above the limit 175000" })
    expect(steps.at(-1)).toMatchObject({ from: 'buyer', move: 'walk-away' })
    expect(seller.cancelled).toEqual(['task-1'])
  })

  it('fails, and releases the seller, when the stream breaks', async () => {
    const seller = new FakeSeller('mh-101', mh101)
    const broken: A2ANegotiationClient = {
      sendMessageStream: async function* (params) {
        yield* seller.sendMessageStream(params)
        throw new Error('socket hang up')
      },
      cancelTask: (params) => seller.cancelTask(params),
    }
    const outcome = await run(seller, { client: async () => broken }).negotiation.outcome

    expect(outcome).toEqual({ kind: 'failed', reason: 'socket hang up' })
    expect(seller.cancelled).toEqual(['task-1'])
  })
})
