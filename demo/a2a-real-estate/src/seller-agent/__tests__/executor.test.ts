import { createHash, randomUUID } from 'node:crypto'

import { Artifact, Message, Part, Role, Task, TaskStatusUpdateEvent } from '@a2a-js/sdk'
import { AgentExecutionEvent, DefaultExecutionEventBus, RequestContext, ServerCallContext } from '@a2a-js/sdk/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { dataPart, dataPartValues, partsToText, stateName, textPart } from '../../shared/a2a'
import { MORTGAGE_VCT, sellerByKey } from '../../shared/cast'
import { IdentityServiceClient } from '../../shared/identity-service'
import { NEGOTIATION_MEDIA_TYPE, NegotiationMove, parseMove } from '../../shared/negotiation'
import { AUTHORIZATION_PROGRESS_KEY, IN_TASK_OID4VP_EXTENSION_URI } from '../../shared/oid4vp-extension'
import { MORTGAGE_QUERY_ID, mortgageDcqlQuery } from '../../shared/presented-credential'
import { counterText, SellerAgentExecutor } from '../executor'

const { BANK_DID } = vi.hoisted(() => ({ BANK_DID: 'did:hedera:testnet:bank_0.0.1' }))

// The trusted lender is the bank of the seed; no seed file is read here.
vi.mock('../../seed/state', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../seed/state')>()),
  loadState: () => ({ bankDid: BANK_DID, sellers: {}, registrations: {} }),
}))

const VERIFIER = 'did:key:z6MkVerifier'
const REQUEST = 'openid4vp://?client_id=did%3Akey%3Az6MkVerifier&request_uri=http%3A%2F%2Flocalhost%3A3000%2Fr%2F1'
const MAPLE_HOMES = sellerByKey('mapleHomes')

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
const digest = (disclosure: string) => createHash('sha256').update(disclosure, 'ascii').digest('base64url')

/** A compact SD-JWT presentation of the bank's credential, shaped as Heka verifies it, minus the signatures. */
function mortgagePresentation(issuer = BANK_DID): string {
  const disclosed = { lender: 'Harbor Bank', valid_until: '2099-12-31' }
  const disclosures = Object.entries(disclosed).map(([name, value]) => b64([`salt-${name}`, name, value]))
  const payload = {
    vct: MORTGAGE_VCT,
    iss: issuer,
    cnf: { kid: 'did:key:z6MkHolder#key-1' },
    status: { status_list: { idx: 3, uri: 'http://localhost:3000/token-status-lists/list-1' } },
    _sd_alg: 'sha-256',
    _sd: disclosures.map(digest),
  }
  const kbJwt = `${b64({ typ: 'kb+jwt' })}.${b64({ aud: VERIFIER, sd_hash: 'x' })}.sig`
  return `${b64({ alg: 'EdDSA' })}.${b64(payload)}.sig~${disclosures.join('~')}~${kbJwt}`
}

/** Heka as one seller's wallet sees it: every session it opens is verified with `presentation`, unless told otherwise. */
function identityService(options: { presentation?: string; sessionState?: string } = {}) {
  let sessions = 0
  const createVerificationSession = vi.fn(async () => ({
    verificationSession: { id: `session-${++sessions}`, state: 'RequestCreated' },
    authorizationRequest: REQUEST,
  }))
  const service = {
    prepareWallet: async () => VERIFIER,
    createVerificationSession,
    getVerificationSession: async (id: string) => ({
      id,
      state: options.sessionState ?? 'ResponseVerified',
      authorizationResponsePayload: {
        vp_token: { [MORTGAGE_QUERY_ID]: [options.presentation ?? mortgagePresentation()] },
      },
    }),
    accessToken: async () => 'access-token',
    notificationsUrl: () => 'ws://localhost:3000/notifications',
    baseOrigin: 'http://localhost:3000',
  }
  return { service: service as unknown as IdentityServiceClient, createVerificationSession }
}

const turn = (move: NegotiationMove): Part[] => [
  textPart(`${move.move} ${move.amount}`),
  dataPart(move, NEGOTIATION_MEDIA_TYPE),
]
const open = (listingId: string, amount: number) => turn({ move: 'open', listingId, amount, currency: 'USD' })
const offer = (amount: number) => turn({ move: 'offer', amount, currency: 'USD' })
const accept = (amount: number) => turn({ move: 'accept', amount, currency: 'USD' })

/** One execution's events, read the way a client reads them. */
class Execution {
  public constructor(
    public readonly taskId: string,
    public readonly contextId: string,
    public readonly events: AgentExecutionEvent[]
  ) {}

  public get updates(): TaskStatusUpdateEvent[] {
    return this.events.flatMap((event) => (event.kind === 'statusUpdate' ? [event.data] : []))
  }

  public get states(): string[] {
    return this.updates.map((update) => stateName(update.status?.state))
  }

  public get artifacts(): Artifact[] {
    return this.events.flatMap((event) =>
      event.kind === 'artifactUpdate' && event.data.artifact ? [event.data.artifact] : []
    )
  }

  public update(state: string): TaskStatusUpdateEvent {
    const found = this.updates.find((update) => stateName(update.status?.state) === state)
    if (!found) throw new Error(`no ${state} update in ${this.states.join(', ')}`)
    return found
  }

  public get last(): { state: string; text: string; metadata?: Record<string, unknown>; counter?: NegotiationMove } {
    const status = this.updates.at(-1)?.status
    return {
      state: stateName(status?.state),
      text: partsToText(status?.message?.parts),
      metadata: status?.message?.metadata,
      counter: parseMove(dataPartValues(status?.message?.parts, NEGOTIATION_MEDIA_TYPE)[0]),
    }
  }
}

/**
 * The executor behind a stand-in for the SDK's request handler: it keeps the tasks as the task store
 * would and hands follow-up turns the task in its current state.
 */
async function sellerAgent(options: Parameters<typeof identityService>[0] = {}, paceMs?: number) {
  const { service, createVerificationSession } = identityService(options)
  const executor = new SellerAgentExecutor(MAPLE_HOMES, service, {
    authorizationTimeoutMs: 2_000,
    pollIntervalMs: 2,
    notifications: false,
    paceMs,
  })
  await executor.initialize()
  const tasks = new Map<string, Task>()

  const record = (event: AgentExecutionEvent) => {
    if (event.kind === 'task') tasks.set(event.data.id, structuredClone(event.data))
    if (event.kind === 'statusUpdate') {
      const task = tasks.get(event.data.taskId)
      if (task) task.status = event.data.status
    }
  }

  const bus = (events: AgentExecutionEvent[]) => {
    const created = new DefaultExecutionEventBus()
    created.on('event', (event) => {
      events.push(event)
      record(event)
    })
    return created
  }

  /** Start an execution; `taskId` continues a task, `contextId` (without it) starts one in that context. */
  const start = (parts: Part[], to: { taskId?: string; contextId?: string; extension?: boolean } = {}) => {
    const task = to.taskId ? tasks.get(to.taskId) : undefined
    const taskId = to.taskId ?? randomUUID()
    const contextId = task?.contextId ?? to.contextId ?? randomUUID()
    const message: Message = {
      messageId: randomUUID(),
      contextId,
      taskId,
      role: Role.ROLE_USER,
      parts,
      metadata: undefined,
      extensions: [],
      referenceTaskIds: [],
    }
    const call = new ServerCallContext({
      requestedExtensions: to.extension === false ? [] : [IN_TASK_OID4VP_EXTENSION_URI],
    })
    const request = { tenant: '', message, configuration: undefined, metadata: undefined }
    const context = new RequestContext(request, taskId, contextId, call, task && structuredClone(task))
    const events: AgentExecutionEvent[] = []
    const done = executor.execute(context, bus(events))
    return { done, execution: new Execution(taskId, contextId, events) }
  }

  const send = async (parts: Part[], to: Parameters<typeof start>[1] = {}) => {
    const { done, execution } = start(parts, to)
    await done
    return execution
  }

  const cancel = async (taskId: string) => {
    const events: AgentExecutionEvent[] = []
    await executor.cancelTask(taskId, bus(events))
    return new Execution(taskId, '', events)
  }

  return { send, start, cancel, createVerificationSession }
}

const counter = (amount: number, round: number, final = false) => ({
  move: 'counter',
  listingId: 'mh-101',
  amount,
  currency: 'USD',
  round,
  final,
})

describe('SellerAgentExecutor', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('negotiates mh-101 to 168,000 after a verified pre-approval, and attaches the agreement', async () => {
    const agent = await sellerAgent()

    const opened = await agent.send(open('mh-101', 140_000))
    expect(opened.events[0].kind).toBe('task')
    expect(opened.states).toEqual(['working', 'auth-required', 'working', 'working', 'input-required'])
    expect(agent.createVerificationSession).toHaveBeenCalledWith({
      publicVerifierId: VERIFIER,
      requestSigner: { method: 'did', did: VERIFIER },
      dcql: { query: mortgageDcqlQuery() },
    })

    // The spec's request under the extension's key, nothing else; the demo's progress under its own.
    const authRequired = opened.update('auth-required').status?.message
    expect(authRequired?.extensions).toEqual([IN_TASK_OID4VP_EXTENSION_URI])
    expect(authRequired?.metadata).toEqual({
      [IN_TASK_OID4VP_EXTENSION_URI]: { authorizationRequest: { client_id: VERIFIER, request_uri: REQUEST } },
      [AUTHORIZATION_PROGRESS_KEY]: {
        authorizationStatus: {
          sessionId: 'session-1',
          state: 'RequestCreated',
          expiresAt: expect.any(String),
          requested: {
            purpose: 'Show a pre-approved mortgage before the price negotiation',
            credentialType: MORTGAGE_VCT,
            claims: ['lender', 'valid_until'],
          },
        },
      },
    })
    expect(opened.updates[2].status?.message?.metadata).toEqual({
      [AUTHORIZATION_PROGRESS_KEY]: { authorizationStatus: expect.objectContaining({ state: 'ResponseVerified' }) },
    })
    expect(opened.last).toMatchObject({
      state: 'input-required',
      text: 'We cannot accept 140,000 USD, but we can come down to 182,000 USD.',
      counter: counter(182_000, 1),
    })

    const { taskId } = opened
    const second = await agent.send(offer(148_000), { taskId })
    expect(second.events[0].kind).toBe('task')
    expect(second.last).toMatchObject({ state: 'input-required', counter: counter(175_000, 2) })

    const third = await agent.send(offer(156_000), { taskId })
    expect(third.last).toMatchObject({
      state: 'input-required',
      text: 'This is as low as we can go: 168,000 USD is our final price.',
      counter: counter(168_000, 3, true),
    })

    const closed = await agent.send(accept(168_000), { taskId })
    expect(closed.events.map((event) => event.kind)).toEqual(['task', 'artifactUpdate', 'statusUpdate'])
    expect(closed.artifacts).toHaveLength(1)
    expect(closed.artifacts[0].name).toBe('agreement')
    expect(dataPartValues(closed.artifacts[0].parts, 'application/json')).toEqual([
      {
        listingId: 'mh-101',
        title: 'Two-storey family house',
        price: 168_000,
        currency: 'USD',
        seller: 'Maple Homes Ltd',
        lender: 'Harbor Bank',
        agreedAt: expect.any(String),
      },
    ])
    expect(closed.last.state).toBe('completed')
    expect(closed.last.metadata).toEqual({
      [AUTHORIZATION_PROGRESS_KEY]: {
        authorizationResult: expect.objectContaining({
          sessionId: 'session-1',
          outcome: 'authorized',
          issuer: BANK_DID,
          claims: { lender: 'Harbor Bank', valid_until: '2099-12-31' },
        }),
      },
    })
  })

  it('words its counters as a seller would: the first answers the offer, the final says it is final', () => {
    const counter = (amount: number, round: number, final = false) => ({
      kind: 'counter' as const,
      amount,
      round,
      final,
    })
    expect(counterText(counter(182_000, 1), 140_000)).toBe(
      'We cannot accept 140,000 USD, but we can come down to 182,000 USD.'
    )
    expect(counterText(counter(175_000, 2), 148_000)).toBe('We can meet you partway at 175,000 USD.')
    expect(counterText(counter(170_000, 3), 156_000)).toBe('We can come down a little more, to 170,000 USD.')
    expect(counterText(counter(168_000, 4, true), 160_000)).toBe(
      'This is as low as we can go: 168,000 USD is our final price.'
    )
  })

  it('waits the pace before each answer, with the same moves', async () => {
    const agent = await sellerAgent({}, 40)

    // Before its first message, and again before the counter that follows the accepted pre-approval.
    let started = Date.now()
    const opened = await agent.send(open('mh-101', 140_000))
    expect(Date.now() - started).toBeGreaterThanOrEqual(75)
    expect(opened.states).toEqual(['working', 'auth-required', 'working', 'working', 'input-required'])
    expect(opened.last.counter).toEqual(counter(182_000, 1))

    started = Date.now()
    const second = await agent.send(offer(148_000), { taskId: opened.taskId })
    expect(Date.now() - started).toBeGreaterThanOrEqual(35)
    expect(second.last.counter).toEqual(counter(175_000, 2))
  })

  it('skips the authorization for a second task in a context a presentation authorized', async () => {
    const agent = await sellerAgent()
    const first = await agent.send(open('mh-101', 140_000))

    const second = await agent.send(open('mh-102', 140_000), { contextId: first.contextId })
    expect(second.states).toEqual(['input-required'])
    expect(agent.createVerificationSession).toHaveBeenCalledTimes(1)

    // An offer at or above the counter takes it; the agreement still names the lender of the context.
    const closed = await agent.send(offer(200_000), { taskId: second.taskId })
    expect(closed.last.state).toBe('completed')
    expect(closed.last.metadata).toBeUndefined()
    expect(dataPartValues(closed.artifacts[0].parts, 'application/json')[0]).toMatchObject({
      listingId: 'mh-102',
      price: 190_000,
      lender: 'Harbor Bank',
    })
  })

  it('rejects a listing this seller does not have, before asking for anything', async () => {
    const agent = await sellerAgent()
    const rejected = await agent.send(open('rr-201', 140_000))

    expect(rejected.states).toEqual(['rejected'])
    expect(rejected.last.text).toBe('Maple Homes does not list rr-201.')
    expect(agent.createVerificationSession).not.toHaveBeenCalled()
  })

  it('rejects a first turn without an open move', async () => {
    const agent = await sellerAgent()

    expect((await agent.send([textPart('How much for mh-101?')])).last).toMatchObject({
      state: 'rejected',
      text: expect.stringContaining(`no data part of type ${NEGOTIATION_MEDIA_TYPE}`),
    })
    expect((await agent.send(offer(150_000))).last.text).toMatch(/starts with an `open` move, not `offer`/)
  })

  it('rejects a client that did not declare the extension, instead of asking it for a presentation', async () => {
    const agent = await sellerAgent()
    const rejected = await agent.send(open('mh-101', 140_000), { extension: false })

    expect(rejected.states).toEqual(['rejected'])
    expect(rejected.last.text).toMatch(/A2A-Extensions/)
    expect(agent.createVerificationSession).not.toHaveBeenCalled()
  })

  it('keeps the counter when an accept names another amount', async () => {
    const agent = await sellerAgent()
    const { taskId } = await agent.send(open('mh-101', 140_000))

    const wrong = await agent.send(accept(175_000), { taskId })
    expect(wrong.last).toMatchObject({ state: 'input-required', counter: counter(182_000, 1) })
    expect(wrong.last.text).toBe('An accept must name our last counter exactly: 182,000 USD, not 175,000 USD.')

    const right = await agent.send(accept(182_000), { taskId })
    expect(right.last.state).toBe('completed')
    expect(dataPartValues(right.artifacts[0].parts, 'application/json')[0]).toMatchObject({ price: 182_000 })
  })

  it('answers a follow-up turn without a move with the counter and a correction', async () => {
    const agent = await sellerAgent()
    const { taskId } = await agent.send(open('mh-101', 140_000))

    const corrected = await agent.send([textPart('Is that your best price?')], { taskId })
    expect(corrected.last).toMatchObject({ state: 'input-required', counter: counter(182_000, 1) })
    expect(corrected.last.text).toMatch(/^The message has no data part .* Answer our counter of 182,000 USD\.$/)
  })

  it('fails with a denied result when the pre-approval comes from a lender it does not trust', async () => {
    const other = 'did:hedera:testnet:other-bank_0.0.9'
    const agent = await sellerAgent({ presentation: mortgagePresentation(other) })
    const failed = await agent.send(open('mh-101', 140_000))

    expect(failed.last.state).toBe('failed')
    expect(failed.last.text).toMatch(/^Authorization denied: credential issued by did:hedera:testnet:other-bank/)
    const result = (failed.last.metadata?.[AUTHORIZATION_PROGRESS_KEY] as { authorizationResult: unknown })
      .authorizationResult
    expect(result).toMatchObject({ sessionId: 'session-1', outcome: 'denied', issuer: other })
    expect(result).not.toHaveProperty('claims')
    expect(failed.last.metadata).not.toHaveProperty([IN_TASK_OID4VP_EXTENSION_URI])
  })

  it('cancels a task waiting for the buyer’s move', async () => {
    const agent = await sellerAgent()
    const { taskId, contextId } = await agent.send(open('mh-101', 140_000))

    const cancelled = await agent.cancel(taskId)
    expect(cancelled.updates).toEqual([expect.objectContaining({ taskId, contextId })])
    expect(cancelled.states).toEqual(['canceled'])
  })

  it('cancels a task waiting for the presentation, and the wait ends without another update', async () => {
    const agent = await sellerAgent({ sessionState: 'RequestCreated' })
    const { done, execution } = agent.start(open('mh-101', 140_000))
    await vi.waitUntil(() => execution.states.includes('auth-required'))

    const cancelled = await agent.cancel(execution.taskId)
    await done
    expect(cancelled.states).toEqual(['canceled'])
    expect(execution.states).toEqual(['working', 'auth-required'])
  })
})
