/**
 * A seller's sales agent: an A2A 1.x server that negotiates the price of one of the seller's
 * listings with a buyer's agent, over one task (the protocol is in src/shared/negotiation.ts).
 *
 * Before it names any price below the asking price, the agent asks for proof that the buyer can
 * pay: the task pauses in `auth-required` with an OID4VP request (the published In-Task
 * Authorization extension) for a mortgage pre-approval, asked with DCQL so that only whether it is
 * pre-approved, by whom and until when is disclosed, never the amount. A verified presentation
 * authorizes the A2A context, so later tasks in it negotiate at once.
 *
 * Heka's verifier confirms the presentation is cryptographically sound and checks the credential's
 * token status list, but it does not decide whose credentials this seller accepts. So after a
 * verified presentation the agent judges the presented credential itself
 * (src/shared/presented-credential.ts): the lender it trusts, the type, the disclosed claims.
 *
 * The process entry point is ./index.ts; this module is importable so the executor can be tested.
 */

import { randomUUID } from 'node:crypto'

import { Artifact, Message, Part, Task, TaskState } from '@a2a-js/sdk'
import { AgentEvent, AgentExecutor, ExecutionEventBus, RequestContext } from '@a2a-js/sdk/server'
import { WebSocket } from 'ws'

import { loadState } from '../seed/state'
import { agentMessage, dataPart, dataPartValues, stateName, statusUpdate, TERMINAL_TASK_STATES } from '../shared/a2a'
import {
  authorizedResult,
  deniedResult,
  NO_PRESENTATION_IN_TIME,
  requestedFromDcql,
} from '../shared/authorization-result'
import { BANK, Seller } from '../shared/cast'
import { IdentityServiceClient } from '../shared/identity-service'
import { Listing } from '../shared/listings'
import {
  AGREEMENT_ARTIFACT,
  Agreement,
  NEGOTIATION_MEDIA_TYPE,
  NegotiationMove,
  openingPosition,
  parseMove,
  SellerDecision,
  SellerPosition,
  sellerRespond,
  SellerTerms,
} from '../shared/negotiation'
import {
  AUTHORIZATION_PROGRESS_KEY,
  AuthorizationProgressMetadata,
  IN_TASK_OID4VP_EXTENSION_URI,
  InTaskOpenId4VpAuthorizationRequest,
  InTaskOpenId4VpAuthorizationResult,
  InTaskOpenId4VpAuthorizationStatus,
  InTaskOpenId4VpMessageMetadata,
} from '../shared/oid4vp-extension'
import { pause } from '../shared/pace'
import {
  evaluateMortgagePresentation,
  mortgageDcqlQuery,
  PresentationRefused,
  PresentedCredential,
  refusalForFailedSession,
  StatusCheck,
} from '../shared/presented-credential'
import { retryUntil } from '../shared/retry'
import { sellerTerms } from './terms'

/** The buyer's mortgage pre-approval: pre-approved, the lender and the validity; never the amount. */
const MORTGAGE_QUERY = mortgageDcqlQuery()

/** The same query in plain fields, so the client can show what is asked (demo addition). */
const MORTGAGE_REQUESTED = requestedFromDcql(
  MORTGAGE_QUERY,
  'Show a pre-approved mortgage before the price negotiation'
)

/** What the agent says as the wallet moves the verifier session along; other states are silent. */
const SESSION_STATE_TEXT: Record<string, string> = {
  RequestUriRetrieved: 'The wallet fetched the request.',
  ResponseVerified: 'Presentation verified; checking the pre-approval.',
}

/** The spec's field under the extension's key, the demo additions under their own. */
function authorizationRequestMetadata(
  request: InTaskOpenId4VpAuthorizationRequest,
  status: InTaskOpenId4VpAuthorizationStatus
): Record<string, unknown> {
  const extension: InTaskOpenId4VpMessageMetadata = { authorizationRequest: request }
  const progress: AuthorizationProgressMetadata = { authorizationStatus: status }
  return { [IN_TASK_OID4VP_EXTENSION_URI]: extension, [AUTHORIZATION_PROGRESS_KEY]: progress }
}

function progressMetadata(progress: AuthorizationProgressMetadata): Record<string, unknown> {
  return { [AUTHORIZATION_PROGRESS_KEY]: progress }
}

const usd = (amount: number) => `${amount.toLocaleString('en-US')} USD`

export class AuthorizationDenied extends Error {
  public constructor(
    message: string,
    /** What the client is told (demo addition); absent only when the denial has no session. */
    public readonly result?: InTaskOpenId4VpAuthorizationResult
  ) {
    super(message)
    this.name = 'AuthorizationDenied'
  }
}

/** Thrown inside the wait loop once `tasks/cancel` set the flag: the execution stops without another update. */
export class TaskCancelled extends Error {
  public constructor() {
    super('task cancelled')
    this.name = 'TaskCancelled'
  }
}

/** The Identity Service closes the notification socket with this code when its access token expires. */
const TOKEN_EXPIRED_CLOSE_CODE = 4001

export interface ExecutorOptions {
  /** Long enough for a human to pick up a phone, scan and consent. */
  authorizationTimeoutMs: number
  /** How often the wait for a presentation looks at the session state; every sixth look also asks Heka. */
  pollIntervalMs?: number
  /**
   * Listen to Heka's notification WebSocket (the default). Tests run without it: the poll fallback
   * then sees every state change, a little later.
   */
  notifications?: boolean
  /**
   * Milliseconds to wait before each answer to the buyer's agent, so that people watching (a
   * recording) can follow the exchange row by row. 0 by default; the moves are the same either way.
   */
  paceMs?: number
}

/** A negotiation that reached a counter: what the next turn is answered against. */
interface Negotiation {
  listing: Listing
  terms: SellerTerms
  position: SellerPosition
  /** Whether the last counter was the floor; a repeated counter says so again. */
  final: boolean
  /** Who pre-approved the buyer's mortgage, as the presented credential disclosed it. */
  lender?: string
  /** Set only when this task ran the authorization; the completion reports it. */
  authorization?: InTaskOpenId4VpAuthorizationResult
}

interface SayOptions {
  metadata?: Record<string, unknown>
  /** Structured parts after the text. */
  parts?: Part[]
}

/** One execution: the task it answers and how it publishes. */
interface Turn {
  taskId: string
  contextId: string
  say(state: TaskState, text: string, options?: SayOptions): void
  publishArtifact(artifact: Artifact): void
}

export class SellerAgentExecutor implements AgentExecutor {
  /** Sessions this agent opened: Heka notifies for every session in the tenant, other verifiers' included. */
  private readonly ownSessions = new Set<string>()
  /** Latest Heka state per session this agent opened — what `authorizationStatus` forwards. */
  private readonly sessionStates = new Map<string, string>()
  /**
   * Contexts a verified presentation authorized, with the lender it disclosed: later tasks in them
   * skip the authorization and their agreements still name the lender.
   */
  private readonly authorizedContexts = new Map<string, { lender?: string }>()
  /** The context of each open task, for the `canceled` event `CancelTask` publishes. */
  private readonly taskContexts = new Map<string, string>()
  /** Negotiations waiting for the buyer's next move, by task. */
  private readonly negotiations = new Map<string, Negotiation>()
  /** Tasks with an execution in progress: only those have a wait loop for a cancellation to stop. */
  private readonly running = new Set<string>()
  /** The first turn of each task while it runs, for a turn that arrives before it ends. */
  private readonly openings = new Map<string, Promise<void>>()
  private readonly cancelled = new Set<string>()

  /** Failed connects since the channel was last open; the retry delay doubles with them, up to 30 s. */
  private reconnects = 0

  /** The verifier DID, set by `initialize`. */
  private verifierDid: string | null = null

  private readonly label: string

  public constructor(
    private readonly seller: Seller,
    private readonly identityService: IdentityServiceClient,
    private readonly options: ExecutorOptions
  ) {
    this.label = `seller-agent ${seller.key}`
  }

  private log(line: string): void {
    console.log(`[${this.label}] ${line}`)
  }

  public async initialize(): Promise<void> {
    this.verifierDid = await this.identityService.prepareWallet()
    this.log(`verifier identity: ${this.verifierDid}`)
    if (this.options.notifications ?? true) this.connectNotifications()
  }

  /**
   * Heka pushes verification-session state changes over a WebSocket, authenticated with this party's
   * access token. Heka closes the socket when that token expires (code 4001), and the socket does not
   * survive a restart of the Identity Service either, so it reconnects with a fresh token rather than go
   * deaf — and `waitForVerifiedPresentation` also asks Heka directly, in case a state change fell into
   * the gap.
   */
  private connectNotifications(): void {
    this.identityService.accessToken().then(
      (token) => this.openNotifications(token),
      (error: Error) => this.reconnectNotifications(`no access token: ${error.message}`)
    )
  }

  private openNotifications(token: string): void {
    const socket = new WebSocket(this.identityService.notificationsUrl(), {
      headers: { Authorization: `Bearer ${token}` },
    })
    socket.on('open', () => {
      this.reconnects = 0
      this.log('notification channel open')
    })
    socket.on('error', (error: Error) => {
      this.log(`notification error: ${error.message}`)
    })
    socket.on('message', (raw: Buffer) => this.onNotification(raw))
    socket.on('close', (code: number) => {
      // An expired token is the normal end of a socket, not a failure: reconnect at once with a new one.
      if (code === TOKEN_EXPIRED_CLOSE_CODE) {
        this.log('notification token expired; reconnecting')
        this.connectNotifications()
        return
      }
      this.reconnectNotifications(`closed (${code})`)
    })
  }

  private reconnectNotifications(reason: string): void {
    const delay = Math.min(30_000, 3_000 * 2 ** this.reconnects++)
    this.log(`notification channel ${reason}; reconnecting in ${delay / 1000}s`)
    setTimeout(() => this.connectNotifications(), delay)
  }

  private onNotification(raw: Buffer): void {
    let message: { type?: string; verificationSession?: { id?: string; state?: string } }
    try {
      message = JSON.parse(raw.toString())
    } catch {
      return
    }

    const session = message.verificationSession
    if (message.type !== 'OpenId4VcVerifier.VerificationSessionStateChanged' || !session?.id) return

    if (!this.ownSessions.has(session.id)) return
    this.log(`session ${session.id.slice(0, 8)} -> ${session.state}`)
    if (session.state) this.noteSessionState(session.id, session.state)
  }

  /** One entry point for the WebSocket and the poll fallback. */
  private noteSessionState(sessionId: string, state: string): void {
    this.sessionStates.set(sessionId, state)
  }

  /**
   * The SDK calls this on `tasks/cancel` and then waits for a final event on the task's bus, so
   * the cancellation is published here. A running execution (waiting for a presentation) sees the
   * flag and stops without another update; a task waiting for the buyer's move has no execution,
   * and its negotiation is simply dropped. A pending verifier session is left to expire on its own.
   */
  public cancelTask = async (taskId: string, eventBus: ExecutionEventBus): Promise<void> => {
    if (this.running.has(taskId)) this.cancelled.add(taskId)
    const contextId = this.taskContexts.get(taskId) ?? ''
    this.taskContexts.delete(taskId)
    this.negotiations.delete(taskId)
    eventBus.publish(AgentEvent.statusUpdate(statusUpdate(taskId, contextId, TaskState.TASK_STATE_CANCELED, undefined)))
    this.log(`task ${taskId.slice(0, 8)} -> canceled`)
  }

  public async execute(context: RequestContext, eventBus: ExecutionEventBus): Promise<void> {
    const userMessage = context.userMessage
    // The SDK's ids: it keys the task's event bus by the task id, so `CancelTask` finds the running task.
    const taskId = context.taskId
    const contextId = context.contextId || randomUUID()

    // The client declares the extension in the `A2A-Extensions` header; without it, it cannot answer
    // an authorization request, so the request is not made (see `open`).
    const extensionActive = context.context.requestedExtensions?.includes(IN_TASK_OID4VP_EXTENSION_URI) ?? false
    if (extensionActive) context.context.addActivatedExtension(IN_TASK_OID4VP_EXTENSION_URI)

    // A2A 1.x: every execution starts with the task (or a message), follow-up turns included.
    const task: Task = context.task ?? {
      id: taskId,
      contextId,
      status: { state: TaskState.TASK_STATE_SUBMITTED, message: undefined, timestamp: new Date().toISOString() },
      artifacts: [],
      history: [userMessage],
      metadata: userMessage.metadata,
    }
    eventBus.publish(AgentEvent.task(task))
    this.taskContexts.set(taskId, contextId)
    this.running.add(taskId)

    const turn: Turn = {
      taskId,
      contextId,
      say: (state, text, options = {}) => {
        // `CancelTask` already published the final `canceled`; anything after it would reopen the task.
        if (this.cancelled.has(taskId)) throw new TaskCancelled()
        const extensions = options.metadata ? [IN_TASK_OID4VP_EXTENSION_URI] : []
        const message = agentMessage(taskId, contextId, text, {
          metadata: options.metadata,
          extensions,
          parts: options.parts,
        })
        eventBus.publish(AgentEvent.statusUpdate(statusUpdate(taskId, contextId, state, message)))
        this.log(`task ${taskId.slice(0, 8)} -> ${stateName(state)}`)
        if (TERMINAL_TASK_STATES.has(state)) {
          this.taskContexts.delete(taskId)
          this.negotiations.delete(taskId)
        }
      },
      publishArtifact: (artifact) => {
        if (this.cancelled.has(taskId)) throw new TaskCancelled()
        eventBus.publish(
          AgentEvent.artifactUpdate({
            taskId,
            contextId,
            artifact,
            append: false,
            lastChunk: true,
            metadata: undefined,
          })
        )
      },
    }

    const work = context.task
      ? this.answer(turn, context.task, userMessage)
      : this.open(turn, userMessage, extensionActive)
    if (!context.task) {
      // A turn that arrives meanwhile only waits for this one to end, however it ends.
      const ended = work.catch(() => undefined)
      this.openings.set(taskId, ended)
    }
    try {
      await work
    } catch (error) {
      if (error instanceof TaskCancelled || this.cancelled.has(taskId)) return
      const denied = error instanceof AuthorizationDenied
      const message = (error as Error).message
      this.log(`task ${taskId.slice(0, 8)} ${denied ? 'denied' : 'failed'}: ${message}`)
      turn.say(
        TaskState.TASK_STATE_FAILED,
        denied ? `Authorization denied: ${message}` : `Agent error: ${message}`,
        denied && error.result ? { metadata: progressMetadata({ authorizationResult: error.result }) } : {}
      )
    } finally {
      if (!context.task) this.openings.delete(taskId)
      this.running.delete(taskId)
      this.cancelled.delete(taskId)
    }
  }

  /** The first turn: an `open` move for a listing of this seller, then the pre-approval, then the first answer. */
  private async open(turn: Turn, message: Message, extensionActive: boolean): Promise<void> {
    const { move, problem } = readMove(message)
    if (!move || move.move !== 'open') {
      const why = problem ?? `a negotiation starts with an \`open\` move, not \`${move?.move}\``
      turn.say(TaskState.TASK_STATE_REJECTED, `Cannot start a negotiation: ${why}.`)
      return
    }
    const found = sellerTerms(this.seller, move.listingId)
    if (!found) {
      turn.say(TaskState.TASK_STATE_REJECTED, `${this.seller.name} does not list ${move.listingId}.`)
      return
    }
    const { listing, terms } = found
    await pause(this.options.paceMs ?? 0)

    let authorization: InTaskOpenId4VpAuthorizationResult | undefined
    let lender = this.authorizedContexts.get(turn.contextId)?.lender
    if (!this.authorizedContexts.has(turn.contextId)) {
      if (!extensionActive) {
        // Declining at once beats waiting out the authorization timeout for an answer that cannot come.
        turn.say(
          TaskState.TASK_STATE_REJECTED,
          `The price negotiation requires a mortgage pre-approval via ${IN_TASK_OID4VP_EXTENSION_URI}, which ` +
            'this client did not declare in the `A2A-Extensions` header.'
        )
        return
      }
      turn.say(
        TaskState.TASK_STATE_WORKING,
        `Thank you for your interest. The house is listed at ${usd(listing.askingPrice)}, and we negotiate with ` +
          'buyers who have a mortgage pre-approval.'
      )
      authorization = await this.authorize(turn)
      lender = typeof authorization.claims?.lender === 'string' ? authorization.claims.lender : undefined
      this.authorizedContexts.set(turn.contextId, { lender })
      this.log(`context ${turn.contextId.slice(0, 8)} authorized`)
      turn.say(
        TaskState.TASK_STATE_WORKING,
        `Thank you, your pre-approval${lender ? ` from ${lender}` : ''} checks out.`
      )
      await pause(this.options.paceMs ?? 0)
    }

    const negotiation: Negotiation = {
      listing,
      terms,
      position: openingPosition(terms),
      final: false,
      lender,
      authorization,
    }
    this.respond(turn, negotiation, sellerRespond(terms, negotiation.position, move.amount), move.amount)
  }

  /** A follow-up turn: the buyer's `offer` or `accept` against the last counter. */
  private async answer(turn: Turn, task: Task, message: Message): Promise<void> {
    if (task.status?.state !== TaskState.TASK_STATE_INPUT_REQUIRED) {
      // Sent while the first turn still waits for the presentation: not a reply to any counter, so it
      // is ignored. It returns only once the first turn has: the SDK settles a task's event bus when an
      // execution returns in a non-waiting state, which would cut the first turn's stream off.
      this.log(`task ${turn.taskId.slice(0, 8)}: turn ignored in ${stateName(task.status?.state)}`)
      await this.openings.get(turn.taskId)
      return
    }
    const negotiation = this.negotiations.get(turn.taskId)
    if (!negotiation) {
      turn.say(
        TaskState.TASK_STATE_INPUT_REQUIRED,
        'This agent has no negotiation for this task; start a new task with an `open` move.'
      )
      return
    }

    await pause(this.options.paceMs ?? 0)
    const { move, problem } = readMove(message)
    const counter = usd(negotiation.position.counter)
    if (!move) {
      this.repeatCounter(turn, negotiation, `${capitalize(problem ?? 'no move')}. Answer our counter of ${counter}.`)
      return
    }
    if (move.move === 'offer') {
      this.respond(turn, negotiation, sellerRespond(negotiation.terms, negotiation.position, move.amount), move.amount)
      return
    }
    if (move.move === 'accept') {
      if (move.amount === negotiation.position.counter) {
        this.conclude(turn, negotiation, negotiation.position.counter)
        return
      }
      this.repeatCounter(
        turn,
        negotiation,
        `An accept must name our last counter exactly: ${counter}, not ${usd(move.amount)}.`
      )
      return
    }
    this.repeatCounter(
      turn,
      negotiation,
      `This task is already negotiating ${negotiation.listing.id}: answer our counter of ${counter} with an ` +
        `\`offer\` or an \`accept\`, not with \`${move.move}\`.`
    )
  }

  private respond(turn: Turn, negotiation: Negotiation, decision: SellerDecision, offer: number): void {
    if (decision.kind === 'deal') {
      this.conclude(turn, negotiation, decision.price)
      return
    }
    negotiation.position = { counter: decision.amount, round: decision.round }
    negotiation.final = decision.final
    turn.say(TaskState.TASK_STATE_INPUT_REQUIRED, counterText(decision, offer), { parts: [counterPart(negotiation)] })
    // After the publish: a cancelled task must not leave a negotiation behind.
    this.negotiations.set(turn.taskId, negotiation)
  }

  /** The last counter again, with why the turn did not move the negotiation. */
  private repeatCounter(turn: Turn, negotiation: Negotiation, text: string): void {
    turn.say(TaskState.TASK_STATE_INPUT_REQUIRED, text, { parts: [counterPart(negotiation)] })
  }

  /** The deal: the agreement as an artifact, then `completed` with the authorization this task ran. */
  private conclude(turn: Turn, negotiation: Negotiation, price: number): void {
    const { listing } = negotiation
    const agreement: Agreement = {
      listingId: listing.id,
      title: listing.title,
      price,
      currency: 'USD',
      seller: this.seller.legalName,
      lender: negotiation.lender,
      agreedAt: new Date().toISOString(),
    }
    turn.publishArtifact({
      artifactId: randomUUID(),
      name: AGREEMENT_ARTIFACT,
      description: `The price ${this.seller.name} and the buyer agreed for ${listing.title}.`,
      parts: [dataPart(agreement)],
      metadata: undefined,
      extensions: [],
    })
    turn.say(
      TaskState.TASK_STATE_COMPLETED,
      `Great, we have a deal at ${usd(price)}. The agreement is attached.`,
      negotiation.authorization
        ? { metadata: progressMetadata({ authorizationResult: negotiation.authorization }) }
        : {}
    )
  }

  private async authorize(turn: Turn): Promise<InTaskOpenId4VpAuthorizationResult> {
    const { request, sessionId, expiresAt } = await this.requestAuthorization(turn.contextId)
    const statusOf = (state: string): InTaskOpenId4VpAuthorizationStatus => ({
      sessionId,
      state,
      expiresAt,
      requested: MORTGAGE_REQUESTED,
    })

    turn.say(TaskState.TASK_STATE_AUTH_REQUIRED, `Please share your ${BANK.credentialName} first.`, {
      metadata: authorizationRequestMetadata(request, statusOf('RequestCreated')),
    })

    const { presented, status } = await this.awaitAuthorization(turn.taskId, sessionId, expiresAt, (state) => {
      const text = SESSION_STATE_TEXT[state]
      if (text) {
        turn.say(TaskState.TASK_STATE_WORKING, text, {
          metadata: progressMetadata({ authorizationStatus: statusOf(state) }),
        })
      }
    })
    return authorizedResult(presented, status)
  }

  private async requestAuthorization(contextId: string) {
    const response = await this.identityService.createVerificationSession({
      publicVerifierId: this.verifierDid as string,
      requestSigner: { method: 'did', did: this.verifierDid as string },
      dcql: { query: MORTGAGE_QUERY },
    })

    const sessionId = response.verificationSession.id
    // The agent's own deadline; the verifier session has a shorter lifetime Heka does not expose.
    const expiresAt = new Date(Date.now() + this.options.authorizationTimeoutMs).toISOString()
    this.ownSessions.add(sessionId)
    this.log(`authorization requested: session ${sessionId.slice(0, 8)} for context ${contextId.slice(0, 8)}`)

    const request: InTaskOpenId4VpAuthorizationRequest = {
      client_id: this.verifierDid as string,
      request_uri: response.authorizationRequest,
    }
    return { sessionId, expiresAt, request }
  }

  private async awaitAuthorization(
    taskId: string,
    sessionId: string,
    expiresAt: string,
    onState: (state: string) => void
  ): Promise<{ presented: PresentedCredential; status: StatusCheck }> {
    const deadline = Date.parse(expiresAt)
    await this.waitForVerifiedPresentation(taskId, sessionId, deadline, onState)

    // Heka verified the signature, the key binding and the status entry. Whether this seller accepts
    // the credential — its lender, its type, what it grants and until when — is decided here, against
    // the presented token itself, never against a seed slot: the slot says what was issued, the token
    // says what was shown.
    try {
      // The session is verified; one failed read of it must not fail a task whose presentation was good.
      const session = await retryUntil(() => this.identityService.getVerificationSession(sessionId), deadline)
      return evaluateMortgagePresentation(session, {
        trustedLender: loadState().bankDid,
        statusListOrigin: this.identityService.baseOrigin,
        now: new Date(),
        log: (line) => this.log(line),
      })
    } catch (error) {
      if (!(error instanceof PresentationRefused)) throw error
      this.log(`presentation refused (${error.reason}): ${error.message}`)
      // Every refusal carries a result for the client, a missing trust anchor included.
      throw new AuthorizationDenied(
        error.message,
        deniedResult(sessionId, error.message, error.presented, error.reason)
      )
    }
  }

  /**
   * Resolve once Heka reports `ResponseVerified`, calling `onState` on every state change on the
   * way (the wallet fetching the request is the first sign of life the buyer can see). The
   * WebSocket is the fast path; every sixth look Heka is asked directly in case a notification
   * fell into a reconnect gap. A cancelled task stops waiting on the next look.
   */
  private waitForVerifiedPresentation(
    taskId: string,
    sessionId: string,
    deadline: number,
    onState: (state: string) => void
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      let reported = 'RequestCreated'
      let ticks = 0
      let checking = false
      const poll = setInterval(async () => {
        if (this.cancelled.has(taskId)) {
          clearInterval(poll)
          reject(new TaskCancelled())
          return
        }
        const state = this.sessionStates.get(sessionId)
        if (state && state !== reported) {
          reported = state
          try {
            onState(state)
          } catch {
            // onState publishes; after a cancel that throws, and the next look ends the wait.
          }
        }
        if (state === 'ResponseVerified') {
          clearInterval(poll)
          resolve()
          return
        }
        if (state === 'Error') {
          // Heka's verifier rejected the presentation (a revoked credential among others); its reason
          // is on the session, not in the notification.
          clearInterval(poll)
          const session = await this.identityService.getVerificationSession(sessionId).catch(() => undefined)
          const refusal = refusalForFailedSession(session ?? { id: sessionId, state }, BANK.credentialName)
          this.log(`presentation refused by the verifier (${refusal.reason}): ${refusal.message}`)
          reject(
            new AuthorizationDenied(
              refusal.message,
              deniedResult(sessionId, refusal.message, undefined, refusal.reason)
            )
          )
          return
        }
        if (Date.now() > deadline) {
          clearInterval(poll)
          reject(new AuthorizationDenied(NO_PRESENTATION_IN_TIME, deniedResult(sessionId, NO_PRESENTATION_IN_TIME)))
          return
        }
        // Belt and braces: every few looks, ask Heka in case the notification never came.
        if (++ticks % 6 === 0 && !checking) {
          checking = true
          try {
            const session = await this.identityService.getVerificationSession(sessionId)
            if (session.state) this.noteSessionState(sessionId, session.state)
          } catch {
            // Transient; the next look tries again and the deadline still bounds the wait.
          } finally {
            checking = false
          }
        }
      }, this.options.pollIntervalMs ?? 500)
    })
  }
}

/**
 * The turn's move: exactly one data part of the negotiation media type, holding a valid move.
 * `problem` says what is wrong otherwise, for a text the buyer's agent can act on.
 */
function readMove(message: Message): { move?: NegotiationMove; problem?: string } {
  const values = dataPartValues(message.parts, NEGOTIATION_MEDIA_TYPE)
  if (values.length !== 1) {
    return {
      problem:
        values.length === 0
          ? `the message has no data part of type ${NEGOTIATION_MEDIA_TYPE}`
          : `the message has ${values.length} data parts of type ${NEGOTIATION_MEDIA_TYPE}, not one`,
    }
  }
  const move = parseMove(values[0])
  return move ? { move } : { problem: 'the negotiation move is not valid (amounts are whole USD)' }
}

/**
 * A counter in words, as a person selling would put it: the first one answers the buyer's opening,
 * later ones come down, and the final one says it is final. The numbers are the move's.
 */
export function counterText(decision: Extract<SellerDecision, { kind: 'counter' }>, offer: number): string {
  const amount = usd(decision.amount)
  if (decision.final) return `This is as low as we can go: ${amount} is our final price.`
  if (decision.round === 1) return `We cannot accept ${usd(offer)}, but we can come down to ${amount}.`
  if (decision.round === 2) return `We can meet you partway at ${amount}.`
  return `We can come down a little more, to ${amount}.`
}

/** The counter as the data part of an `input-required` message: what the buyer's agent answers. */
function counterPart(negotiation: Negotiation): Part {
  const counter: NegotiationMove = {
    move: 'counter',
    listingId: negotiation.listing.id,
    amount: negotiation.position.counter,
    currency: 'USD',
    round: negotiation.position.round,
    final: negotiation.final,
  }
  return dataPart(counter, NEGOTIATION_MEDIA_TYPE)
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
