import { describe, expect, it } from 'vitest'

import { fetchFrom } from '../../core/__tests__/helpers'
import { fetchAuthoritativeEntry, fetchPublisherEntries } from '../publisher-catalog'

const entry = (identifier: string, version?: string) => ({
  identifier,
  type: 'application/a2a-agent-card+json',
  url: 'https://a.example/c',
  version,
})
const doc = (...entries: unknown[]) => JSON.stringify({ specVersion: '0.9', entries })

describe('fetchPublisherEntries', () => {
  it('reads both well-known names and keeps one entry per identifier and version', async () => {
    const fetchFn = fetchFrom({
      'https://a.example/.well-known/ai-catalog.json': doc(entry('urn:air:a.example:one', '1.0.0')),
      'https://a.example/.well-known/ard.json': doc(
        entry('urn:air:a.example:one', '1.0.0'),
        entry('urn:air:a.example:two')
      ),
    })
    const { entries, unreadable } = await fetchPublisherEntries('a.example', fetchFn)
    expect(entries.map((item) => item.identifier)).toEqual(['urn:air:a.example:one', 'urn:air:a.example:two'])
    expect(unreadable).toEqual([])
  })

  it('reads a domain that serves only one of the names, and says which one it could not read', async () => {
    const fetchFn = fetchFrom({ 'https://a.example/.well-known/ard.json': doc(entry('urn:air:a.example:one')) })
    const { entries, unreadable } = await fetchPublisherEntries('a.example', fetchFn)
    expect(entries).toHaveLength(1)
    expect(unreadable).toEqual([{ url: 'https://a.example/.well-known/ai-catalog.json', reason: 'HTTP 404' }])
  })

  it('skips documents without an entries array and entries without an identifier', async () => {
    const fetchFn = fetchFrom({
      'https://a.example/.well-known/ai-catalog.json': JSON.stringify({ specVersion: '0.9' }),
      'https://a.example/.well-known/ard.json': doc({ type: 'x' }, entry('urn:air:a.example:one')),
    })
    const { entries, unreadable } = await fetchPublisherEntries('a.example', fetchFn)
    expect(entries).toHaveLength(1)
    expect(unreadable[0].reason).toBe('not a document with an entries array')
  })
})

describe('fetchAuthoritativeEntry', () => {
  it('finds the publisher’s entry by identifier and version', async () => {
    const fetchFn = fetchFrom({
      'https://a.example/.well-known/ai-catalog.json': doc(
        entry('urn:air:a.example:one', '1.0.0'),
        entry('urn:air:a.example:one', '2.0.0')
      ),
    })
    expect((await fetchAuthoritativeEntry('a.example', 'urn:air:a.example:one', '2.0.0', fetchFn)).entry?.version).toBe(
      '2.0.0'
    )
    expect(
      (await fetchAuthoritativeEntry('a.example', 'urn:air:a.example:one', '3.0.0', fetchFn)).entry
    ).toBeUndefined()
  })
})
