/**
 * Search over the registry's index, in ARD v1.0's shape (§5.3.2): a `query` with `text` (required)
 * and `filter` (optional), ranked results with a relevance `score` and the registry as `source`.
 *
 * The score is lexical, standing in for a semantic index: the share of the query's terms an entry
 * has, and how prominently it has them (see `relevance`). ARD: it "MUST NOT be interpreted by
 * orchestrators as a cryptographic trust, compliance, or safety rating"; the stand-in neither
 * verifies trust manifests nor ranks by them.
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

/** Singular and plural meet: "houses" finds "house", "sale" finds "sales". */
const stem = (term: string) => term.replace(/s$/, '')

/**
 * What one occurrence of a query term in each field says about the entry: its name says most, a
 * sample query least.
 */
const FIELD_WEIGHTS: Array<[weight: number, field: (entry: AiCatalogEntry) => string[]]> = [
  [0.5, (entry) => (entry.displayName ? [entry.displayName] : [])],
  [0.3, (entry) => (entry.description ? [entry.description] : [])],
  [0.2, (entry) => entry.tags ?? []],
  [0.15, (entry) => entry.capabilities ?? []],
  [0.1, (entry) => entry.representativeQueries ?? []],
]

/**
 * 0 to 100: the share of the query's terms the entry has, scaled by how prominently it has them.
 * An entry with every term scores 90 to 100, by the weighted occurrences of each term (capped at 1).
 */
export function relevance(entry: AiCatalogEntry, text: string): number {
  const wanted = [...new Set(terms(text).map(stem))]
  if (!wanted.length) return 0
  const fields = FIELD_WEIGHTS.map(([weight, field]) => [weight, field(entry).flatMap(terms).map(stem)] as const)
  const strengths = wanted.map((term) =>
    Math.min(
      1,
      fields.reduce((sum, [weight, words]) => sum + weight * words.filter((word) => word === term).length, 0)
    )
  )
  const coverage = strengths.filter((strength) => strength > 0).length / wanted.length
  const prominence = strengths.reduce((sum, strength) => sum + strength, 0) / wanted.length
  return Math.round(100 * coverage * (0.9 + 0.1 * prominence))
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
