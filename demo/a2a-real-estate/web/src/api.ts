/**
 * The page's side of the user agent's API: a session per chat, its events as server-sent events,
 * and the user's messages and decisions as small POSTs. Refusals come back as messages to show.
 */

import { useEffect, useState } from 'react'

import { type ChatEvent, foldEvents } from '../../src/user-agent/chat/events'

export interface AgentConfig {
  registrar: { name: string; did?: string }
  simulatedHolder: boolean
  llm: boolean
}

async function json<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => ({}))) as T & { error?: string }
  if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`)
  return body
}

export const getConfig = async () => json<AgentConfig>(await fetch('/api/config'))

export async function createSession(): Promise<string> {
  const { sessionId } = await json<{ sessionId: string }>(await fetch('/api/sessions', { method: 'POST' }))
  return sessionId
}

/** A request to the chat; resolves to the refusal's message, or undefined when it was accepted. */
export async function send(
  sessionId: string,
  action: string,
  body: Record<string, string>
): Promise<string | undefined> {
  try {
    await json(
      await fetch(`/api/sessions/${sessionId}/${action}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    )
    return undefined
  } catch (error) {
    return (error as Error).message
  }
}

/**
 * The session's events, folded by id. The server replays every event on each (re)connection, and
 * folding a replay changes nothing, so a dropped connection simply resumes.
 */
export function useChatEvents(sessionId: string | undefined): { events: ChatEvent[]; connected: boolean } {
  const [events, setEvents] = useState<ChatEvent[]>([])
  const [connected, setConnected] = useState(false)

  useEffect(() => {
    setEvents([])
    if (!sessionId) return
    const source = new EventSource(`/api/sessions/${sessionId}/events`)
    source.onopen = () => setConnected(true)
    source.onerror = () => setConnected(false)
    source.onmessage = (message: MessageEvent<string>) => {
      const event = JSON.parse(message.data) as ChatEvent
      setEvents((current) => foldEvents(current, event))
    }
    return () => source.close()
  }, [sessionId])

  return { events, connected }
}
