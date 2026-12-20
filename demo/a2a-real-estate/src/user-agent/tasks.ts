/**
 * A2A engagement, from the orchestrator's side.
 *
 * Streams a task with the agent and keeps the progress so the UI can poll it. When the agent
 * pauses in `auth-required`, the OID4VP request it carries is surfaced for the operator — shown as
 * a QR for Heka Wallet, or handed to the in-process simulated holder — and everything the agent
 * says about the presentation afterwards (demo additions to the extension, see
 * src/shared/oid4vp-extension.ts) is kept on the task and in the audit.
 */

import { AgentCard, Message, Role, SendMessageRequest, TaskStatusUpdateEvent } from '@a2a-js/sdk'
import {
  BeforeArgs,
  CallInterceptor,
  Client,
  ClientFactory,
  ClientFactoryOptions,
  DefaultAgentCardResolver,
  JsonRpcTransportFactory,
  ServiceParameters,
  withA2AExtensions,
} from '@a2a-js/sdk/client'
import { randomUUID } from 'node:crypto'

import { AuditLog } from '../core/audit'
import { partsToText, stateName, textPart } from '../shared/a2a'
import { IdentityServiceClient } from '../shared/identity-service'
import { NO_PRESENTATION_IN_TIME } from '../shared/authorization-result'
import { SimulatedWallet } from '../shared/simulated-wallet'
import {
  AUTHORIZATION_PROGRESS_KEY,
  AuthorizationProgressMetadata,
  IN_TASK_OID4VP_EXTENSION_URI,
  InTaskOpenId4VpMessageMetadata,
} from '../shared/oid4vp-extension'
import { AuthorizationView, presentationFrom, PresentationView, sourceOf, toAuthorizationState } from './presentation'

export interface TaskEvent {
  at: string
  state: string
  text?: string
}

export interface TrackedTask {
  id: string
  /** The catalog entry it was engaged from — what "Run again in this context" engages again. */
  identifier: string
  publisher: string
  resource: string
  state: string
  startedAt: string
  events: TaskEvent[]
  /** The agent's own identifiers, from the first stream event. */
  a2a?: { taskId: string; contextId: string }
  /** The verification the user's agent ran at engagement time — the verdict the browser held is never trusted. */
  preflight?: { verdict: string; auditId: string; verifiedAt: string }
  /** From `auth-required` on; its state follows the verifier session, then the outcome. */
  authorization?: AuthorizationView
  /** What was verified (or refused), with the source only this side knows. */
  presentation?: PresentationView
  result?: string
  error?: string
}

const FINAL_STATES = ['authorized', 'denied', 'expired', 'failed']

/** The spec's part: the authorization request, under the extension's key. */
function extensionMetadata(update: TaskStatusUpdateEvent): InTaskOpenId4VpMessageMetadata | undefined {
  return update.status?.message?.metadata?.[IN_TASK_OID4VP_EXTENSION_URI] as InTaskOpenId4VpMessageMetadata | undefined
}

/** The demo additions: the session's progress and the result, under their own key. */
function progressMetadata(update: TaskStatusUpdateEvent): AuthorizationProgressMetadata | undefined {
  return update.status?.message?.metadata?.[AUTHORIZATION_PROGRESS_KEY] as AuthorizationProgressMetadata | undefined
}

/**
 * Fold one status update into the task. Pure — the audit side effects live in `consume` — and
 * exported so the folding can be tested without an agent.
 */
export function applyStatusUpdate(task: TrackedTask, update: TaskStatusUpdateEvent): { text?: string } {
  const text = partsToText(update.status?.message?.parts) || undefined
  const state = stateName(update.status?.state)

  task.state = state
  task.events.push({ at: update.status?.timestamp || new Date().toISOString(), state, text })

  const request = extensionMetadata(update)?.authorizationRequest
  const progress = progressMetadata(update)
  const status = progress?.authorizationStatus
  const result = progress?.authorizationResult

  if (state === 'auth-required' && request?.request_uri) {
    task.authorization = {
      request: request.request_uri,
      clientId: request.client_id,
      sessionId: status?.sessionId,
      state: status ? toAuthorizationState(status.state) : 'requested',
      expiresAt: status?.expiresAt,
      requested: status?.requested,
    }
  } else if (status && task.authorization && !FINAL_STATES.includes(task.authorization.state)) {
    task.authorization.state = toAuthorizationState(status.state)
    // The wallet moved and nobody pressed Send or Simulate here: the request was scanned.
    if (task.authorization.state !== 'requested' && !task.authorization.source) task.authorization.source = 'qr'
  }

  if (state === 'completed') {
    task.result = text
    if (task.authorization) task.authorization.state = 'authorized'
    if (result) task.presentation = presentationFrom(result, sourceOf(task.authorization, result))
  }

  if (state === 'failed') {
    task.error = text
    // Denied or expired only with the agent's result; without one the agent failed, and nobody refused anything.
    if (task.authorization) {
      task.authorization.state = !result ? 'failed' : result.reason === NO_PRESENTATION_IN_TIME ? 'expired' : 'denied'
    }
    if (result) task.presentation = presentationFrom(result, sourceOf(task.authorization, result))
  }

  return { text }
}

/** What the tracker needs from an A2A client — the SDK's, or a stand-in in tests. */
export type A2AStreamClient = Pick<Client, 'sendMessageStream'>

/** Declares the In-Task Auth extension on every message call, as the extension requires. */
class InTaskAuthExtensionInterceptor implements CallInterceptor {
  public async before(args: BeforeArgs): Promise<void> {
    const method = args.input?.method
    if (method !== 'sendMessage' && method !== 'sendMessageStream') return
    args.options ??= {}
    args.options.serviceParameters = ServiceParameters.createFrom(
      args.options.serviceParameters,
      withA2AExtensions(IN_TASK_OID4VP_EXTENSION_URI)
    )
  }

  public async after(): Promise<void> {
    return
  }
}

/** A JSON-RPC client for the agent: from the verified card, or (no card at hand) the card at a URL. */
export async function a2aClient(target: AgentCard | string): Promise<Client> {
  const card = typeof target === 'string' ? await new DefaultAgentCardResolver().resolve(target) : target
  const factory = new ClientFactory(
    ClientFactoryOptions.createFrom(ClientFactoryOptions.default, {
      transports: [new JsonRpcTransportFactory()],
      clientConfig: { interceptors: [new InTaskAuthExtensionInterceptor()] },
    })
  )
  return factory.createFromAgentCard(card)
}

export interface TaskTrackerOptions {
  /** The agent's URL from the environment; used only when the verified card is not at hand. */
  agentUrl: string
  client?: (card: AgentCard | string) => Promise<A2AStreamClient>
}

export class TaskTracker {
  private readonly tasks = new Map<string, TrackedTask>()
  private wallet: SimulatedWallet | undefined
  private readonly client: (card: AgentCard | string) => Promise<A2AStreamClient>

  public constructor(
    private readonly audit: AuditLog,
    private readonly identityService: IdentityServiceClient,
    private readonly options: TaskTrackerOptions
  ) {
    this.client = options.client ?? a2aClient
  }

  public get(id: string): TrackedTask | undefined {
    return this.tasks.get(id)
  }

  /** Newest first, like the audit: the engagement you just started is the one you look for. */
  public list(): TrackedTask[] {
    return [...this.tasks.values()].reverse()
  }

  /** True while the operator can still present against this task. */
  public awaitingPresentation(
    task: TrackedTask | undefined
  ): task is TrackedTask & { authorization: AuthorizationView } {
    return Boolean(task?.authorization && !FINAL_STATES.includes(task.authorization.state))
  }

  /**
   * Start a task with the agent. `target.card` is the card that was just verified: the client talks
   * to the URL in those bytes rather than fetching the agent's live, unattested card again.
   * `contextId` continues an earlier conversation, which the agent may have authorized already.
   */
  public async start(
    target: { identifier: string; publisher: string; resource: string; card?: AgentCard },
    prompt: string,
    preflight?: TrackedTask['preflight'],
    contextId?: string
  ): Promise<TrackedTask> {
    const task: TrackedTask = {
      id: randomUUID(),
      identifier: target.identifier,
      publisher: target.publisher,
      resource: target.resource,
      state: 'submitted',
      startedAt: new Date().toISOString(),
      events: [],
      preflight,
    }
    this.tasks.set(task.id, task)

    const message: Message = {
      messageId: randomUUID(),
      contextId: contextId ?? '',
      taskId: '',
      role: Role.ROLE_USER,
      parts: [textPart(prompt)],
      metadata: undefined,
      extensions: [IN_TASK_OID4VP_EXTENSION_URI],
      referenceTaskIds: [],
    }
    const params: SendMessageRequest = { tenant: '', message, configuration: undefined, metadata: undefined }

    // Consume the stream in the background; the UI polls this task.
    void this.consume(target.card ?? this.options.agentUrl, params, task)
    return task
  }

  private async consume(target: AgentCard | string, params: SendMessageRequest, task: TrackedTask): Promise<void> {
    try {
      const client = await this.client(target)
      for await (const response of client.sendMessageStream(params)) {
        const payload = response.payload
        if (payload?.$case === 'task') {
          task.state = stateName(payload.value.status?.state)
          task.a2a = { taskId: payload.value.id, contextId: payload.value.contextId }
          continue
        }
        if (payload?.$case !== 'statusUpdate') continue

        const update = payload.value
        const { text } = applyStatusUpdate(task, update)
        const state = stateName(update.status?.state)

        if (state === 'auth-required') {
          this.audit.record('authorization', task.resource, 'authorization requested', {
            step: text,
            via: 'OID4VP In-Task Auth extension',
            sessionId: task.authorization?.sessionId,
          })
        }

        // The presentation is the evidence: it goes into the audit with the decision it settled.
        if (state === 'completed') {
          if (task.authorization) {
            this.audit.record(
              'authorization',
              task.resource,
              'task completed after verified presentation',
              task.presentation ? { presentation: task.presentation } : undefined
            )
          } else {
            // Nothing was presented in this task: the agent had authorized its context before.
            this.audit.record('authorization', task.resource, 'task completed in a context authorized earlier', {
              contextId: task.a2a?.contextId,
            })
          }
        }

        if (state === 'failed') {
          // A refused or expired presentation is a decision; anything else is the agent failing.
          const decided = task.authorization?.state === 'denied' || task.authorization?.state === 'expired'
          if (decided) {
            this.audit.record(
              'denial',
              task.resource,
              text ?? 'task failed',
              task.presentation ? { presentation: task.presentation } : undefined
            )
          } else {
            this.audit.record('engagement_refused', task.resource, 'UNAVAILABLE', { reason: text ?? 'task failed' })
          }
        }
      }
    } catch (error) {
      task.state = 'failed'
      task.error = (error as Error).message
      // The stream broke (the agent went down or restarted): nobody decided anything about a credential.
      this.audit.record('engagement_refused', task.resource, 'UNAVAILABLE', { reason: task.error })
    }
  }

  /** Present the mortgage pre-approval from the in-process holder against an OID4VP request. */
  private async presentWithSimulatedHolder(authorizationRequest: string): Promise<void> {
    this.wallet ??= new SimulatedWallet(this.identityService)
    // `present` brings the holder up, and re-mints its credential if the seed changed since.
    await this.wallet.present(authorizationRequest)
  }

  public async simulatePresentation(task: TrackedTask & { authorization: AuthorizationView }): Promise<void> {
    // Set before presenting: the agent's next update may land before `present` returns.
    task.authorization.source = 'simulated'
    await this.presentWithSimulatedHolder(task.authorization.request)

    this.audit.record('authorization', task.resource, 'presentation submitted (simulated holder)', {
      note: 'in-process holder, not the operator’s phone',
    })
  }
}
