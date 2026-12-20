import { describe, expect, it } from 'vitest'

import { ChatEvent, foldEvents } from '../chat/events'

const message = (id: string, text: string, pending?: boolean): ChatEvent => ({
  id,
  at: '2026-12-20T12:00:00Z',
  kind: 'agent-message',
  text,
  pending,
})

describe('foldEvents', () => {
  it('appends new ids and replaces a known one where it first appeared', () => {
    const events = [message('a', 'Searching…', true), message('b', 'Found 4')].reduce(foldEvents, [] as ChatEvent[])
    const folded = foldEvents(events, message('a', 'Searching…', false))

    expect(folded.map((event) => event.id)).toEqual(['a', 'b'])
    expect(folded[0]).toMatchObject({ pending: false })
    // The input is left as it was: the page keeps state immutably.
    expect(events[0]).toMatchObject({ pending: true })
  })

  it('makes a replay of the same events idempotent', () => {
    const stream = [message('a', 'one'), message('b', 'two'), message('a', 'one, updated')]
    const once = stream.reduce(foldEvents, [] as ChatEvent[])
    expect(stream.reduce(foldEvents, once)).toEqual(once)
  })
})
