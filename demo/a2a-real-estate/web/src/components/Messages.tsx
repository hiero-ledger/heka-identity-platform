import type { AgentMessageEvent, ErrorEvent, UserMessageEvent } from '../../../src/user-agent/chat/events'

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
      <p>
        {event.text}
        {event.pending && (
          <span className="typing" aria-label="working">
            <span />
            <span />
            <span />
          </span>
        )}
      </p>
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
