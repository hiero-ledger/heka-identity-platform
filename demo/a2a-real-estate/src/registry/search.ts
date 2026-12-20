/**
 * Search over the registry's index, in ARD v1.0's shape (§5.3.2): a `query` with `text` (required)
 * and `filter` (optional), ranked results with a relevance `score` and the registry as `source`.
 *
 * The score is lexical overlap with the entry's discovery terms, standing in for a semantic
 * index. ARD: it "MUST NOT be interpreted by orchestrators as a cryptographic trust, compliance,
 * or safety rating"; the stand-in neither verifies trust manifests nor ranks by them.
 *
 * Results carry what ARD requires and what helps to choose among them, and leave out the rest,
 * trust manifests included: the identifier and version name the authoritative entry, which the
 * user's agent reads from the publisher.
 */

import { urnPublisherDomain } from '../core/verify'
import { AiCatalogEntry } from '../core/types'

export interface SearchRequest {
  query?: { text?: unknown; filter?: unknown }
  pageSize?: unknown
}

export interface SearchResult {
  identifier: string
  displayName?: string
  description?: string
  type: string
  url?: string
  data?: unknown
  version?: string
  updatedAt?: string
  tags?: string[]
  capabilities?: string[]
  score: number
  source: string
}

export class SearchError extends Error {}

/** Filter keys the stand-in indexes: core terms and the derived `publisher` key. */
const FILTER_KEYS = ['type', 'tags', 'capabilities', 'version', 'publisher'] as const
type FilterKey = (typeof FILTER_KEYS)[number]

const STOP_WORDS = new Set([
  'a',
  'an',
  'the',
  'for',
  'of',
  'to',
  'in',
  'on',
  'me',
  'my',
  'i',
  'and',
  'or',
  'with',
  'find',
  'that',
])

function terms(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((term) => term && !STOP_WORDS.has(term))
}

/** The values an entry has for a filter key; `publisher` is derived from the identifier, as ARD defines it. */
function valuesOf(entry: AiCatalogEntry, key: FilterKey): unknown[] {
  if (key === 'publisher') return [urnPublisherDomain(entry.identifier)].filter(Boolean)
  const value = entry[key]
  return Array.isArray(value) ? value : value === undefined ? [] : [value]
}

function parseFilter(filter: unknown): Array<[FilterKey, unknown[]]> {
  if (filter === undefined) return []
  if (!filter || typeof filter !== 'object' || Array.isArray(filter)) throw new SearchError('filter must be an object')
  return Object.entries(filter).map(([key, value]) => {
    if (!(FILTER_KEYS as readonly string[]).includes(key)) {
      throw new SearchError(`unsupported filter key "${key}"; this registry filters on ${FILTER_KEYS.join(', ')}`)
    }
    return [key as FilterKey, Array.isArray(value) ? value : [value]]
  })
}

export function relevance(entry: AiCatalogEntry, text: string): number {
  const wanted = [...new Set(terms(text))]
  if (!wanted.length) return 0
  const haystack = new Set(
    terms(
      [
        entry.displayName,
        entry.description,
        ...(entry.tags ?? []),
        ...(entry.capabilities ?? []),
        ...(entry.representativeQueries ?? []),
      ]
        .filter(Boolean)
        .join(' ')
    )
  )
  const hits = wanted.filter((term) => haystack.has(term) || haystack.has(term.replace(/s$/, ''))).length
  return Math.round((hits / wanted.length) * 100)
}

function result(entry: AiCatalogEntry, score: number, source: string): SearchResult {
  const { identifier, displayName, description, type, url, data, version, updatedAt, tags, capabilities } = entry
  return {
    identifier,
    displayName,
    description,
    type,
    url,
    data,
    version,
    updatedAt,
    tags,
    capabilities,
    score,
    source,
  }
}

export function search(index: AiCatalogEntry[], request: SearchRequest, source: string): { results: SearchResult[] } {
  const text = request.query?.text
  if (typeof text !== 'string' || !text.trim()) throw new SearchError('query.text is required')
  const filter = parseFilter(request.query?.filter)
  const pageSize = request.pageSize === undefined ? 10 : Number(request.pageSize)
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new SearchError('pageSize must be 1 to 100')

  const matching = index.filter((entry) =>
    filter.every(([key, values]) => valuesOf(entry, key).some((value) => values.includes(value)))
  )
  return {
    results: matching
      .map((entry) => ({ entry, score: relevance(entry, text) }))
      .filter(({ score }) => score > 0)
      // Ties keep the crawl order, so repeated searches answer the same.
      .sort((a, b) => b.score - a.score)
      .slice(0, pageSize)
      .map(({ entry, score }) => result(entry, score, source)),
  }
}
