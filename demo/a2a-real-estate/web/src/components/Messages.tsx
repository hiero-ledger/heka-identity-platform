import type { AgentMessageEvent, ErrorEvent, UserMessageEvent } from '../../../src/user-agent/chat/events'
import { Typing } from './common'

export function UserMessage({ event }: { event: UserMessageEvent }) {
  return (
    <div className="message message-user">
      <p>{event.text}</p>
    </div>
  )
}

export function AgentMessage({ event }: { event: AgentMessageEvent }) {
  return (
    <div className="message message-agent">
      <span className="avatar" aria-hidden>
        A
      </span>
      {event.typing ? (
        <p className="typing-bubble">
          <Typing label="writing" />
        </p>
      ) : (
        <p>
          {event.text}
          {event.pending && <Typing label="working" />}
        </p>
      )}
    </div>
  )
}

export function ErrorMessage({ event }: { event: ErrorEvent }) {
  return (
    <div className="message message-error" role="alert">
      <p>{event.message}</p>
    </div>
  )
}
