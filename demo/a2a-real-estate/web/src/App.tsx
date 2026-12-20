import { type FormEvent, type KeyboardEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

import type { ChatEvent } from '../../src/user-agent/chat/events'
import { type AgentConfig, createSession, getConfig, send, useChatEvents } from './api'
import { CriteriaCard, SearchCard, VerificationCard } from './components/Discovery'
import { ListingsCard } from './components/ListingsCard'
import { AgentMessage, ErrorMessage, UserMessage } from './components/Messages'
import { AgreementCard, AgreementDraftCard, AuthorizationCard, NegotiationCard } from './components/Negotiation'

const EXAMPLE_TASK =
  'Find a house currently for sale with 2 floors, at least 75 square meters each. ' +
  'Negotiate the price: target budget 150K$, max acceptable price 175K$.'

/** How close to the bottom counts as following the chat. */
const FOLLOW_PX = 160

export function App() {
  const [config, setConfig] = useState<AgentConfig>()
  const [sessionId, setSessionId] = useState<string>()
  const [draft, setDraft] = useState('')
  const [notice, setNotice] = useState<string>()
  const { events, connected } = useChatEvents(sessionId)
  const chat = useRef<HTMLElement>(null)
  const following = useRef(true)
  const count = useRef(0)

  const newChat = useCallback(async () => {
    setNotice(undefined)
    try {
      setSessionId(await createSession())
    } catch (error) {
      setNotice(`Could not start a chat: ${(error as Error).message}`)
    }
  }, [])

  useEffect(() => {
    // Only the answer of the effect still mounted counts (development mounts effects twice).
    let mounted = true
    getConfig().then(
      (loaded) => mounted && setConfig(loaded),
      (error: Error) => mounted && setNotice(`Could not reach the agent: ${error.message}`)
    )
    createSession().then(
      (id) => mounted && setSessionId(id),
      (error: Error) => mounted && setNotice(`Could not start a chat: ${error.message}`)
    )
    return () => {
      mounted = false
    }
  }, [])

  // A new card always comes into view; a card changing in place does only while the user follows the chat.
  useLayoutEffect(() => {
    const element = chat.current
    if (!element) return
    const grew = events.length > count.current
    count.current = events.length
    if (grew || following.current) element.scrollTo({ top: element.scrollHeight, behavior: 'smooth' })
  }, [events])

  const act = async (action: string, body: Record<string, string>) => {
    if (!sessionId) return
    setNotice(await send(sessionId, action, body))
  }

  const submit = async (event?: FormEvent) => {
    event?.preventDefault()
    const text = draft.trim()
    if (!text || !sessionId) return
    const refusal = await send(sessionId, 'messages', { text })
    setNotice(refusal)
    if (!refusal) setDraft('')
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      void submit()
    }
  }

  const render = (event: ChatEvent) => {
    switch (event.kind) {
      case 'user-message':
        return <UserMessage event={event} />
      case 'agent-message':
        return <AgentMessage event={event} />
      case 'criteria':
        return <CriteriaCard event={event} />
      case 'search':
        return <SearchCard event={event} />
      case 'verification':
        return <VerificationCard event={event} config={config} />
      case 'listings':
        return <ListingsCard event={event} onPick={(identifier, listingId) => act('pick', { identifier, listingId })} />
      case 'negotiation':
        return <NegotiationCard event={event} onCancel={() => act('cancel', { negotiationId: event.negotiationId })} />
      case 'authorization':
        return (
          <AuthorizationCard
            event={event}
            simulatedHolder={config?.simulatedHolder ?? false}
            onPresentSimulated={() => act('present-simulated', { negotiationId: event.negotiationId })}
          />
        )
      case 'agreement':
        return (
          <AgreementCard
            event={event}
            onPrepare={() => act('agreement', { negotiationId: event.negotiationId, action: 'prepare' })}
            onAnother={() => act('agreement', { negotiationId: event.negotiationId, action: 'another' })}
          />
        )
      case 'agreement-draft':
        return <AgreementDraftCard event={event} />
      case 'error':
        return <ErrorMessage event={event} />
    }
  }

  return (
    <div className="app">
      <header className="app-header">
        <div>
          <h1>Your agent</h1>
          <p className="trust-anchor" title={config?.registrar.did}>
            Trusts registrations from <strong>{config?.registrar.name ?? '…'}</strong>
          </p>
        </div>
        <div className="header-side">
          {config?.simulatedHolder && <span className="chip chip-dev">Simulated holder on (development)</span>}
          {sessionId && !connected && <span className="chip">Reconnecting…</span>}
          <button type="button" className="secondary" onClick={() => void newChat()}>
            New chat
          </button>
        </div>
      </header>

      <main
        className="chat"
        ref={chat}
        onScroll={(event) => {
          const element = event.currentTarget
          following.current = element.scrollHeight - element.scrollTop - element.clientHeight < FOLLOW_PX
        }}
      >
        <div className="chat-column">
          {events.length === 0 ? (
            <div className="empty">
              <h2>What should your agent do?</h2>
              <p className="muted">
                It searches a discovery registry for real estate seller agents, verifies each one, and negotiates the
                price of the house you pick.
              </p>
              <button type="button" className="example" onClick={() => setDraft(EXAMPLE_TASK)}>
                {EXAMPLE_TASK}
              </button>
            </div>
          ) : (
            events.map((event) => (
              <div key={event.id} className={`event event-${event.kind}`}>
                {render(event)}
              </div>
            ))
          )}
        </div>
      </main>

      <form className="composer" onSubmit={submit}>
        <div className="chat-column">
          {notice && <p className="notice">{notice}</p>}
          <div className="composer-row">
            <textarea
              value={draft}
              rows={2}
              placeholder="Describe the house you are looking for and your budget"
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={onKeyDown}
            />
            <button type="submit" disabled={!draft.trim() || !sessionId}>
              Send
            </button>
          </div>
        </div>
      </form>
    </div>
  )
}
