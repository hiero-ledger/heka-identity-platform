import { describe, expect, it } from 'vitest'

import { AiCatalogEntry } from '../../core/types'
import { relevance, search, SearchError } from '../search'

const SOURCE = 'http://localhost:4200/'

const entry = (domain: string, overrides: Partial<AiCatalogEntry> = {}): AiCatalogEntry => ({
  identifier: `urn:air:${domain}:house-sales:agent`,
  displayName: `${domain} sales agent`,
  description: 'Sells houses and negotiates their price.',
  type: 'application/a2a-agent-card+json',
  url: `https://${domain}/.well-known/agent-card.json`,
  version: '1.0.0',
  updatedAt: '2026-12-20T12:00:00.000Z',
  tags: ['real-estate', 'houses'],
  representativeQueries: ['find a house for sale', 'negotiate the price of a house'],
  trustManifests: [{ contributor: 'did:hedera:testnet:z6Mk_0.0.1' }],
  extensions: { 'com.example.x': { url: 'https://x.example' } },
  ...overrides,
})

const INDEX = [
  entry('maple-homes.example'),
  entry('city-lofts.example', { tags: ['real-estate', 'apartments'] }),
  entry('weather.example', {
    identifier: 'urn:air:weather.example:forecast',
    displayName: 'Forecasts',
    description: 'Weather forecasts.',
    type: 'application/mcp-server-card+json',
    tags: ['weather'],
    representativeQueries: ['what is the weather tomorrow'],
  }),
]

describe('search', () => {
  it('ranks by relevance and leaves out entries that do not match the text', () => {
    const { results } = search(INDEX, { query: { text: 'find a house for sale' } }, SOURCE)
    expect(results.map((result) => result.identifier)).toEqual([
      'urn:air:maple-homes.example:house-sales:agent',
      'urn:air:city-lofts.example:house-sales:agent',
    ])
    // Both have every term; "houses" among Maple Homes' tags puts it a little higher.
    expect(results.map((result) => result.score)).toEqual([97, 96])
    expect(results[0]).toMatchObject({
      score: 97,
      source: SOURCE,
      version: '1.0.0',
      updatedAt: '2026-12-20T12:00:00.000Z',
    })
  })

  it('returns what selects among results, not the trust manifests or extensions', () => {
    const [result] = search(INDEX, { query: { text: 'house for sale' } }, SOURCE).results
    expect(result).not.toHaveProperty('trustManifests')
    expect(result).not.toHaveProperty('extensions')
    expect(result).not.toHaveProperty('representativeQueries')
  })

  it('filters on core terms and on the publisher derived from the identifier', () => {
    const byType = search(
      INDEX,
      { query: { text: 'forecasts', filter: { type: 'application/mcp-server-card+json' } } },
      SOURCE
    )
    expect(byType.results.map((result) => result.identifier)).toEqual(['urn:air:weather.example:forecast'])

    const byTag = search(INDEX, { query: { text: 'house for sale', filter: { tags: ['apartments'] } } }, SOURCE)
    expect(byTag.results.map((result) => result.identifier)).toEqual(['urn:air:city-lofts.example:house-sales:agent'])

    const byPublisher = search(
      INDEX,
      { query: { text: 'house', filter: { publisher: ['maple-homes.example'] } } },
      SOURCE
    )
    expect(byPublisher.results).toHaveLength(1)
  })

  it.each([
    ['no text', { query: {} }, /text is required/],
    [
      'an unsupported filter key',
      { query: { text: 'house', filter: { '$.trustManifests[*].contributor': ['x'] } } },
      /unsupported filter key/,
    ],
    ['a filter that is not an object', { query: { text: 'house', filter: ['type'] } }, /filter must be an object/],
    ['a page size out of range', { query: { text: 'house' }, pageSize: 101 }, /pageSize/],
  ])('refuses a request with %s', (_case, request, message) => {
    expect(() => search(INDEX, request, SOURCE)).toThrow(SearchError)
    expect(() => search(INDEX, request, SOURCE)).toThrow(message)
  })

  it('limits results to the page size', () => {
    expect(search(INDEX, { query: { text: 'house' }, pageSize: 1 }, SOURCE).results).toHaveLength(1)
  })
})

describe('relevance', () => {
  it('scores the share of meaningful query terms an entry has, plurals included', () => {
    expect(relevance(entry('a.example'), 'houses for sale')).toBe(97)
    expect(relevance(entry('a.example'), 'house boat')).toBe(47)
    expect(relevance(entry('a.example'), 'find the')).toBe(0)
  })

  it('scores an entry with every term 90 to 100, by how prominently it has them', () => {
    const named = entry('a.example', { displayName: 'House sales agent' })
    const sampled = entry('b.example', { description: 'Sells lofts.', tags: [] })
    expect(relevance(named, 'house for sale')).toBe(98)
    expect(relevance(sampled, 'house for sale')).toBe(94)
    expect(relevance(entry('c.example', { displayName: 'Agent', description: '', tags: [] }), 'sale')).toBe(91)
  })
})
