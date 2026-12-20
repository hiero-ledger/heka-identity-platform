/**
 * Small builders for A2A 1.x messages and events, shared by the seller agent and the A2A client.
 * The 1.x types are protobuf-shaped: every member is present, and a part's content is a tagged
 * union (`{ $case: 'text', value }`).
 */

import { randomUUID } from 'node:crypto'

import { Message, Part, Role, TaskState, TaskStatusUpdateEvent } from '@a2a-js/sdk'

export function textPart(text: string): Part {
  return { content: { $case: 'text', value: text }, metadata: undefined, filename: '', mediaType: 'text/plain' }
}

/** The text of every text part, joined with a space; other content is ignored. */
export function partsToText(parts: Part[] | undefined): string {
  return (parts ?? [])
    .map((part) => (part.content?.$case === 'text' ? part.content.value : ''))
    .filter(Boolean)
    .join(' ')
}

/** A structured part; the media type names the schema its value follows. */
export function dataPart(value: unknown, mediaType = 'application/json'): Part {
  return { content: { $case: 'data', value }, metadata: undefined, filename: '', mediaType }
}

/** The values of the data parts with this media type, in order; other parts are ignored. */
export function dataPartValues(parts: Part[] | undefined, mediaType: string): unknown[] {
  return (parts ?? []).flatMap((part) =>
    part.content?.$case === 'data' && part.mediaType === mediaType ? [part.content.value] : []
  )
}

export function agentMessage(
  taskId: string,
  contextId: string,
  text: string,
  options: { metadata?: Record<string, unknown>; extensions?: string[]; parts?: Part[] } = {}
): Message {
  return {
    messageId: randomUUID(),
    contextId,
    taskId,
    role: Role.ROLE_AGENT,
    // The text first, for people; structured parts after it, for agents.
    parts: [textPart(text), ...(options.parts ?? [])],
    metadata: options.metadata,
    extensions: options.extensions ?? [],
    referenceTaskIds: [],
  }
}

export function statusUpdate(
  taskId: string,
  contextId: string,
  state: TaskState,
  message: Message | undefined
): TaskStatusUpdateEvent {
  return { taskId, contextId, status: { state, message, timestamp: new Date().toISOString() }, metadata: undefined }
}

/** The states after which a task takes no more messages. `auth-required` is not one of them. */
export const TERMINAL_TASK_STATES: ReadonlySet<TaskState> = new Set<TaskState>([
  TaskState.TASK_STATE_COMPLETED,
  TaskState.TASK_STATE_CANCELED,
  TaskState.TASK_STATE_FAILED,
  TaskState.TASK_STATE_REJECTED,
])

/** The short names this demo uses in its journal, audit and UI, keyed by the 1.x enum. */
const STATE_NAMES: Partial<Record<TaskState, string>> = {
  [TaskState.TASK_STATE_SUBMITTED]: 'submitted',
  [TaskState.TASK_STATE_WORKING]: 'working',
  [TaskState.TASK_STATE_INPUT_REQUIRED]: 'input-required',
  [TaskState.TASK_STATE_AUTH_REQUIRED]: 'auth-required',
  [TaskState.TASK_STATE_COMPLETED]: 'completed',
  [TaskState.TASK_STATE_CANCELED]: 'canceled',
  [TaskState.TASK_STATE_FAILED]: 'failed',
  [TaskState.TASK_STATE_REJECTED]: 'rejected',
}

export function stateName(state: TaskState | undefined): string {
  return (state !== undefined && STATE_NAMES[state]) || 'unknown'
}
