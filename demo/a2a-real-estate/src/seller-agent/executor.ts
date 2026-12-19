/**
 * Acme Invoice Agent — an A2A server whose sensitive step requires a verifiable
 * authorization from a human, over the published OID4VP In-Task Auth extension.
 *
 * The shape of the demo: the agent works happily until it reaches the payment export, then
 * pauses in `auth-required` carrying an OID4VP request. It resumes only once the operator has
 * presented a Finance Data Officer credential — disclosing role and organisation, nothing else.
 *
 * One addition over the reference demo, and it is the point of this one: Heka's verifier confirms
 * the presentation is cryptographically sound but does **not** consult the issuer's status list,
 * nor constrain the issuer. So after a valid presentation this agent evaluates the presented
 * credential itself (src/shared/presented-credential.ts). Without that, revoking the officer
 * credential would not actually deny anything.
 *
 * The process entry point is ./index.ts; this module is importable so the executor can be tested.
 */

import { randomUUID } from 'node:crypto'

import { A2A_PROTOCOL_VERSION, AgentCard, Message, Task, TaskState } from '@a2a-js/sdk'
import { AgentEvent, AgentExecutor, ExecutionEventBus, RequestContext } from '@a2a-js/sdk/server'
import { WebSocket } from 'ws'

import { agentMessage, partsToText, stateName, statusUpdate } from '../shared/a2a'
import { loadState } from '../seed/state'
import { OFFICER_CREDENTIAL } from '../shared/demo-config'
import { IdentityServiceClient } from '../shared/identity-service'
import {
  authorizedResult,
  deniedResult,
  NO_PRESENTATION_IN_TIME,
  requestedFromDefinition,
} from '../shared/authorization-result'
import {
  evaluateOfficerPresentation,
  officerPresentationDefinition,
  PresentationRefused,
  PresentedCredential,
  refusalForFailedSession,
  StatusCheck,
} from '../shared/presented-credential'
import { retryUntil } from '../shared/retry'
import {
  IN_TASK_OID4VP_EXTENSION_URI,
  InTaskOpenId4VpAuthorizationRequest,
  InTaskOpenId4VpAuthorizationResult,
  InTaskOpenId4VpAuthorizationStatus,
  InTaskOpenId4VpExtension,
  InTaskOpenId4VpMessageMetadata,
} from '../shared/oid4vp-extension'
import { prepareInvoiceReport, SENSITIVE_STEP } from './invoice-work'

/** Ask for the officer credential, disclosing only role and organisation. */
const OFFICER_PRESENTATION_DEFINITION = officerPresentationDefinition(
  'Authorize preparation of a supplier payment export'
)

/** The same definition in plain fields, so the client can show what is asked (demo addition). */
const OFFICER_REQUESTED = requestedFromDefinition(OFFICER_PRESENTATION_DEFINITION)

/** What the agent says as the wallet moves the verifier session along; other states are silent. */
const SESSION_STATE_TEXT: Record<string, string> = {
  RequestUriRetrieved: 'The wallet fetched the request.',
  ResponseVerified: "Presentation verified; checking the credential's status.",
}

/** The extension's metadata slot: one key, the spec field plus the labelled demo additions. */
function withExtension(metadata: InTaskOpenId4VpMessageMetadata): Record<string, unknown> {
  return { [IN_TASK_OID4VP_EXTENSION_URI]: metadata }
}

/**
 * The agent's live card. `publicUrl` is what A2A clients actually connect to, so it must be
 * reachable from the client, not just from here (they are different hosts under Docker).
 */
export function agentCard(publicUrl: string): AgentCard {
  return {
    name: 'Acme Invoice Agent',
    description: 'Autonomous supplier invoice reconciliation and payment preparation.',
    supportedInterfaces: [
      { protocolBinding: 'JSONRPC', protocolVersion: A2A_PROTOCOL_VERSION, url: publicUrl, tenant: '' },
    ],
    provider: { organization: 'Acme Corp GmbH', url: 'https://acme-invoices.example' },
    version: '1.0.0',
    capabilities: {
      streaming: true,
      pushNotifications: false,
      extendedAgentCard: false,
      extensions: [
        {
          uri: IN_TASK_OID4VP_EXTENSION_URI,
          description: 'Sensitive task steps require an OID4VP presentation from the operator',
          required: false,
          params: { oid4vpVersions: ['1.0'] },
        } satisfies InTaskOpenId4VpExtension,
      ],
    },
    defaultInputModes: ['text'],
    defaultOutputModes: ['text'],
    skills: [
      {
        id: 'invoice-reconciliation',
        name: 'Supplier invoice reconciliation',
        description: 'Reconciles supplier invoices for a period and prepares a payment export.',
        tags: ['finance', 'invoices'],
        examples: ['Reconcile May supplier invoices and prepare the payment export'],
        inputModes: ['text'],
        outputModes: ['text'],
        securityRequirements: [],
      },
    ],
    securitySchemes: {},
    securityRequirements: [],
    signatures: [],
  }
}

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
}

export class InvoiceAgentExecutor implements AgentExecutor {
  /** Sessions this agent opened: Heka notifies for every session in the tenant, other verifiers' included. */
  private readonly ownSessions = new Set<string>()
  /** Latest Heka state per session this agent opened — what `authorizationStatus` forwards. */
  private readonly sessionStates = new Map<string, string>()
  /** Contexts a verified presentation authorized: later tasks in them skip the authorization. */
  private readonly authorizedContexts = new Set<string>()
  /** The context of each task, for the `canceled` event `CancelTask` publishes. */
  private readonly taskContexts = new Map<string, string>()
  private readonly cancelled = new Set<string>()

  /** Failed connects since the channel was last open; the retry delay doubles with them, up to 30 s. */
  private reconnects = 0

  /** The verifier DID, set by `initialize`. */
  private verifierDid: string | null = null

  public constructor(
    private readonly identityService: IdentityServiceClient,
    private readonly options: ExecutorOptions
  ) {}

  public async initialize(): Promise<void> {
    this.verifierDid = await this.identityService.prepareWallet()
    console.log(`[seller-agent] verifier identity: ${this.verifierDid}`)
    this.connectNotifications()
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
      console.log('[seller-agent] notification channel open')
    })
    socket.on('error', (error: Error) => {
      console.log(`[seller-agent] notification error: ${error.message}`)
    })
    socket.on('message', (raw: Buffer) => this.onNotification(raw))
    socket.on('close', (code: number) => {
      // An expired token is the normal end of a socket, not a failure: reconnect at once with a new one.
      if (code === TOKEN_EXPIRED_CLOSE_CODE) {
        console.log('[seller-agent] notification token expired; reconnecting')
        this.connectNotifications()
        return
      }
      this.reconnectNotifications(`closed (${code})`)
    })
  }

  private reconnectNotifications(reason: string): void {
    const delay = Math.min(30_000, 3_000 * 2 ** this.reconnects++)
    console.log(`[seller-agent] notification channel ${reason}; reconnecting in ${delay / 1000}s`)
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
    console.log(`[seller-agent] session ${session.id.slice(0, 8)} -> ${session.state}`)
    if (session.state) this.noteSessionState(session.id, session.state)
  }

  /** One entry point for the WebSocket and the poll fallback. */
  private noteSessionState(sessionId: string, state: string): void {
    this.sessionStates.set(sessionId, state)
  }

  /**
   * The SDK calls this on `tasks/cancel` and then waits for a final event on the task's bus, so
   * the cancellation is published here; the running execution sees the flag and stops without
   * another update. A pending verifier session is left to expire on its own.
   */
  public cancelTask = async (taskId: string, eventBus: ExecutionEventBus): Promise<void> => {
    this.cancelled.add(taskId)
    const contextId = this.taskContexts.get(taskId) ?? ''
    eventBus.publish(AgentEvent.statusUpdate(statusUpdate(taskId, contextId, TaskState.TASK_STATE_CANCELED, undefined)))
  }

  public async execute(context: RequestContext, eventBus: ExecutionEventBus): Promise<void> {
    const userMessage = context.userMessage
    // The SDK's ids: it keys the task's event bus by the task id, so `CancelTask` finds the running task.
    const taskId = context.taskId
    const contextId = context.contextId || randomUUID()

    // The client declares the extension in the `A2A-Extensions` header; without it, it cannot answer
    // an authorization request, so the request is not made (see below).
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

    const say = (state: TaskState, text: string, metadata?: Record<string, unknown>) => {
      // `CancelTask` already published the final `canceled`; anything after it would reopen the task.
      if (this.cancelled.has(taskId)) throw new TaskCancelled()
      const extensions = metadata ? [IN_TASK_OID4VP_EXTENSION_URI] : []
      const message = agentMessage(taskId, contextId, text, { metadata, extensions })
      eventBus.publish(AgentEvent.statusUpdate(statusUpdate(taskId, contextId, state, message)))
      console.log(`[seller-agent] task ${taskId.slice(0, 8)} -> ${stateName(state)}`)
    }

    // Set only when this task ran the authorization itself; a context authorized earlier has none.
    let result: InTaskOpenId4VpAuthorizationResult | undefined

    try {
      say(TaskState.TASK_STATE_WORKING, 'Reconciling supplier invoices for the period…')

      // Routine work needs no authorization; only the export does.
      if (!this.authorizedContexts.has(contextId)) {
        if (!extensionActive) {
          // Declining at once beats waiting out the authorization timeout for an answer that cannot come.
          say(
            TaskState.TASK_STATE_REJECTED,
            `${SENSITIVE_STEP} requires in-task authorization via ${IN_TASK_OID4VP_EXTENSION_URI}, which this ` +
              'client did not declare in the `A2A-Extensions` header.'
          )
          return
        }
        say(TaskState.TASK_STATE_WORKING, `Reconciliation complete. ${SENSITIVE_STEP} requires authorization.`)

        const { request, sessionId, expiresAt } = await this.requestAuthorization(taskId, contextId)
        const statusOf = (state: string): InTaskOpenId4VpAuthorizationStatus => ({
          sessionId,
          state,
          expiresAt,
          requested: OFFICER_REQUESTED,
        })

        say(
          TaskState.TASK_STATE_AUTH_REQUIRED,
          'Present a Finance Data Officer credential to authorize the payment export.',
          withExtension({ authorizationRequest: request, authorizationStatus: statusOf('RequestCreated') })
        )

        const { presented, status } = await this.awaitAuthorization(taskId, sessionId, expiresAt, (state) => {
          const text = SESSION_STATE_TEXT[state]
          if (text) say(TaskState.TASK_STATE_WORKING, text, withExtension({ authorizationStatus: statusOf(state) }))
        })
        result = authorizedResult(presented, status)
        this.authorizedContexts.add(contextId)
        console.log(`[seller-agent] context ${contextId.slice(0, 8)} authorized`)
        say(TaskState.TASK_STATE_WORKING, 'Authorization accepted. Preparing the payment export…')
      }

      // Cancelled while waiting: `canceled` was already published; anything more would reopen the task.
      if (this.cancelled.has(taskId)) return

      const report = await prepareInvoiceReport(collectText(context), (reason) =>
        console.log(`[seller-agent] task ${taskId.slice(0, 8)}: deterministic report (${reason})`)
      )
      if (this.cancelled.has(taskId)) return
      say(TaskState.TASK_STATE_COMPLETED, report, result ? withExtension({ authorizationResult: result }) : undefined)
    } catch (error) {
      if (error instanceof TaskCancelled || this.cancelled.has(taskId)) return
      const denied = error instanceof AuthorizationDenied
      console.log(
        `[seller-agent] task ${taskId.slice(0, 8)} ${denied ? 'denied' : 'failed'}: ${(error as Error).message}`
      )
      const message = (error as Error).message
      say(
        TaskState.TASK_STATE_FAILED,
        denied ? `Authorization denied: ${message}` : `Agent error: ${message}`,
        denied && error.result ? withExtension({ authorizationResult: error.result }) : undefined
      )
    } finally {
      this.cancelled.delete(taskId)
    }
  }

  private async requestAuthorization(taskId: string, contextId: string) {
    const response = await this.identityService.createVerificationSession({
      publicVerifierId: this.verifierDid as string,
      requestSigner: { method: 'did', did: this.verifierDid as string },
      presentationExchange: { definition: OFFICER_PRESENTATION_DEFINITION },
    })

    const sessionId = response.verificationSession.id
    // The agent's own deadline; the verifier session has a shorter lifetime Heka does not expose.
    const expiresAt = new Date(Date.now() + this.options.authorizationTimeoutMs).toISOString()
    this.ownSessions.add(sessionId)
    console.log(
      `[seller-agent] authorization requested: session ${sessionId.slice(0, 8)} for context ${contextId.slice(0, 8)}`
    )

    return {
      sessionId,
      expiresAt,
      request: {
        client_id: this.verifierDid as string,
        request_uri: response.authorizationRequest,
      } as InTaskOpenId4VpAuthorizationRequest,
    }
  }

  private async awaitAuthorization(
    taskId: string,
    sessionId: string,
    expiresAt: string,
    onState: (state: string) => void
  ): Promise<{ presented: PresentedCredential; status: StatusCheck }> {
    const deadline = Date.parse(expiresAt)
    await this.waitForVerifiedPresentation(taskId, sessionId, deadline, onState)

    // Heka verified the signature and the key binding. Whether this relying party accepts the
    // credential — its issuer, its type, and whether it is still live — is decided here, against
    // the presented token itself. Never against a seed slot: the slot says what was issued, the
    // token says what was shown.
    try {
      // The session is verified; one failed read of it must not fail a task whose presentation was good.
      const session = await retryUntil(() => this.identityService.getVerificationSession(sessionId), deadline)
      const evaluated = evaluateOfficerPresentation(session, {
        trustedIssuer: loadState().issuerDid,
        statusListOrigin: this.identityService.baseOrigin,
        log: (line) => console.log(`[seller-agent] ${line}`),
      })
      return evaluated
    } catch (error) {
      if (!(error instanceof PresentationRefused)) throw error
      console.log(`[seller-agent] presentation refused (${error.reason}): ${error.message}`)
      // Every refusal carries a result for the client, a missing trust anchor included.
      throw new AuthorizationDenied(
        error.message,
        deniedResult(sessionId, error.message, error.presented, error.reason)
      )
    }
  }

  /**
   * Resolve once Heka reports `ResponseVerified`, calling `onState` on every state change on the
   * way (the wallet fetching the request is the first sign of life the operator can see). The
   * WebSocket is the fast path; every few seconds Heka is asked directly in case a notification
   * fell into a reconnect gap. A cancelled task stops waiting on the next tick.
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
            // onState publishes; after a cancel that throws, and the next tick ends the wait.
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
          const refusal = refusalForFailedSession(session ?? { id: sessionId, state }, OFFICER_CREDENTIAL.role)
          console.log(`[seller-agent] presentation refused by the verifier (${refusal.reason}): ${refusal.message}`)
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
        // Belt and braces: every few seconds, ask Heka in case the notification never came.
        if (++ticks % 6 === 0 && !checking) {
          checking = true
          try {
            const session = await this.identityService.getVerificationSession(sessionId)
            if (session.state) this.noteSessionState(sessionId, session.state)
          } catch {
            // Transient; the next tick tries again and the deadline still bounds the wait.
          } finally {
            checking = false
          }
        }
      }, 500)
    })
  }
}

function collectText(context: RequestContext): string {
  const history = context.task?.history ?? []
  const messages = history.some((m) => m.messageId === context.userMessage.messageId)
    ? history
    : [...history, context.userMessage]

  return messages.map((message: Message) => partsToText(message.parts)).join('\n')
}
