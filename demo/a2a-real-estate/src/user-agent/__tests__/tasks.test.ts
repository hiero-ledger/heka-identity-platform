import { TaskState, TaskStatusUpdateEvent } from '@a2a-js/sdk'
import { describe, expect, it } from 'vitest'

import { AuditLog } from '../../core/audit'
import { agentMessage, statusUpdate as a2aStatusUpdate } from '../../shared/a2a'
import { IdentityServiceClient } from '../../shared/identity-service'

import {
  AUTHORIZATION_PROGRESS_KEY,
  AuthorizationProgressMetadata,
  IN_TASK_OID4VP_EXTENSION_URI,
  InTaskOpenId4VpMessageMetadata,
} from '../../shared/oid4vp-extension'
import { applyStatusUpdate, TaskTracker, TrackedTask } from '../tasks'

const REQUESTED = {
  purpose: 'Authorize the export',
  credentialType: 'urn:heka:role-credential:v1',
  claims: ['role', 'org'],
}

const STATES: Record<string, TaskState> = {
  working: TaskState.TASK_STATE_WORKING,
  'auth-required': TaskState.TASK_STATE_AUTH_REQUIRED,
  completed: TaskState.TASK_STATE_COMPLETED,
  failed: TaskState.TASK_STATE_FAILED,
}

/** The request goes under the extension's key and the progress under the demo's, as the seller agent sends them. */
function update(
  state: 'working' | 'auth-required' | 'completed' | 'failed',
  text: string,
  metadata?: InTaskOpenId4VpMessageMetadata & AuthorizationProgressMetadata
): TaskStatusUpdateEvent {
  const { authorizationRequest, ...progress } = metadata ?? {}
  const message = agentMessage('agent-task', 'agent-context', text, {
    metadata: metadata
      ? {
          ...(authorizationRequest ? { [IN_TASK_OID4VP_EXTENSION_URI]: { authorizationRequest } } : {}),
          [AUTHORIZATION_PROGRESS_KEY]: progress,
        }
      : undefined,
  })
  const event = a2aStatusUpdate('agent-task', 'agent-context', STATES[state], message)
  return { ...event, status: { ...event.status!, timestamp: '2026-09-28T10:00:00.000Z' } }
}

const fresh = (): TrackedTask => ({
  id: 't1',
  identifier: 'urn:air:acme-invoices.example:finance:invoice-agent',
  publisher: 'acme-invoices.example',
  resource: 'Acme Invoice Agent',
  state: 'submitted',
  startedAt: '2026-09-28T09:59:59.000Z',
  events: [],
})

const authRequired = () =>
  update('auth-required', 'Present a credential.', {
    authorizationRequest: { client_id: 'did:key:verifier', request_uri: 'openid4vp://?request_uri=x' },
    authorizationStatus: {
      sessionId: 'sess-1',
      state: 'RequestCreated',
      expiresAt: '2026-09-28T10:03:00.000Z',
      requested: REQUESTED,
    },
  })

const statusUpdate = (state: string, text: string) =>
  update('working', text, {
    authorizationStatus: { sessionId: 'sess-1', state, expiresAt: '2026-09-28T10:03:00.000Z', requested: REQUESTED },
  })

describe('applyStatusUpdate', () => {
  it('opens the authorization from auth-required with what is asked and when it expires', () => {
    const task = fresh()
    applyStatusUpdate(task, authRequired())

    expect(task.state).toBe('auth-required')
    expect(task.events).toHaveLength(1)
    expect(task.authorization).toEqual({
      request: 'openid4vp://?request_uri=x',
      clientId: 'did:key:verifier',
      sessionId: 'sess-1',
      state: 'requested',
      expiresAt: '2026-09-28T10:03:00.000Z',
      requested: REQUESTED,
    })
  })

  it('moves the state on each working update and infers a scan when nothing was pressed', () => {
    const task = fresh()
    applyStatusUpdate(task, authRequired())
    applyStatusUpdate(task, statusUpdate('RequestUriRetrieved', 'The wallet fetched the request.'))

    expect(task.authorization?.state).toBe('wallet-fetched')
    expect(task.authorization?.source).toBe('qr')
  })

  it("keeps the source the user's agent set", () => {
    const task = fresh()
    applyStatusUpdate(task, authRequired())
    task.authorization!.source = 'simulated'
    applyStatusUpdate(
      task,
      statusUpdate('ResponseVerified', 'Presentation verified; checking the credential’s status.')
    )

    expect(task.authorization).toMatchObject({ state: 'verified', source: 'simulated' })
  })

  it('settles as authorized with the presentation on completed', () => {
    const task = fresh()
    applyStatusUpdate(task, authRequired())
    task.authorization!.source = 'simulated'
    applyStatusUpdate(
      task,
      update('completed', 'Payment export prepared.', {
        authorizationResult: {
          sessionId: 'sess-1',
          outcome: 'authorized',
          claims: { role: 'Finance Data Officer' },
          vpToken: 'ey',
        },
      })
    )

    expect(task.result).toBe('Payment export prepared.')
    expect(task.authorization?.state).toBe('authorized')
    expect(task.presentation).toMatchObject({
      outcome: 'authorized',
      source: 'simulated',
      claims: { role: 'Finance Data Officer' },
    })
  })

  it('settles as denied with the refused presentation on failed', () => {
    const task = fresh()
    applyStatusUpdate(task, authRequired())
    applyStatusUpdate(
      task,
      update('failed', 'Authorization denied: revoked', {
        authorizationResult: { sessionId: 'sess-1', outcome: 'denied', reason: 'revoked', vpToken: 'ey' },
      })
    )

    expect(task.error).toBe('Authorization denied: revoked')
    expect(task.authorization?.state).toBe('denied')
    expect(task.presentation).toMatchObject({ outcome: 'denied', source: 'qr' })
  })

  it('settles as expired when the agent gave up waiting', () => {
    const task = fresh()
    applyStatusUpdate(task, authRequired())
    applyStatusUpdate(
      task,
      update('failed', 'Authorization denied: no presentation was received in time', {
        authorizationResult: {
          sessionId: 'sess-1',
          outcome: 'denied',
          reason: 'no presentation was received in time',
        },
      })
    )

    expect(task.authorization?.state).toBe('expired')
    expect(task.presentation?.source).toBe('unknown')
  })

  it('settles as failed, not denied, when the agent fails without deciding', () => {
    const task = fresh()
    applyStatusUpdate(task, authRequired())
    applyStatusUpdate(task, update('failed', 'Agent error: connect ECONNREFUSED'))

    expect(task.authorization?.state).toBe('failed')
    expect(task.presentation).toBeUndefined()
  })

  it('leaves a task without the extension untouched beyond state and events', () => {
    const task = fresh()
    applyStatusUpdate(task, update('working', 'Reconciling…'))

    expect(task.authorization).toBeUndefined()
    expect(task.events[0]).toEqual({ at: '2026-09-28T10:00:00.000Z', state: 'working', text: 'Reconciling…' })
  })
})

describe('TaskTracker.start', () => {
  const target = {
    identifier: 'urn:air:acme-invoices.example:finance:invoice-agent',
    publisher: 'acme-invoices.example',
    resource: 'Acme Invoice Agent',
  }

  function tracker() {
    const sent: unknown[] = []
    const used: unknown[] = []
    const tasks = new TaskTracker(new AuditLog(), {} as IdentityServiceClient, {
      agentUrl: 'http://agent',
      client: async (card) => {
        used.push(card)
        return {
          // A stand-in for the SDK's stream: records the request and ends at once.
          sendMessageStream: async function* (params: unknown) {
            sent.push(params)
          },
        }
      },
    })
    return { tasks, sent, used }
  }

  it('continues an earlier context when asked to', async () => {
    const { tasks, sent } = tracker()
    await tasks.start(target, 'Run it again', undefined, 'ctx-1')
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(sent[0]).toMatchObject({
      message: { contextId: 'ctx-1', parts: [{ content: { $case: 'text', value: 'Run it again' } }] },
    })
  })

  it('talks to the verified card when it has one, and to the configured URL otherwise', async () => {
    const card = { name: 'Acme Invoice Agent', url: 'http://verified/' }
    const { tasks, used } = tracker()
    await tasks.start({ ...target, card: card as never }, 'Go')
    await tasks.start(target, 'Go')

    expect(used).toEqual([card, 'http://agent'])
  })
})
