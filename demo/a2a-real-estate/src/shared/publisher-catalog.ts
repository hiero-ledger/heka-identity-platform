/**
 * A publisher's own entries, read from its domain the way ARD §5.1 resolves them: both
 * `/.well-known/ai-catalog.json` and `/.well-known/ard.json`, whose entries are all the domain's.
 *
 * The registry crawls with this, and the user's agent uses it to read the authoritative entry
 * behind a search result: ARD lets a result omit most of an entry, trust manifests included, and
 * names the authoritative entry by its identifier and version.
 */

import { AiCatalogEntry } from '../core/types'

export const WELL_KNOWN_DOCUMENTS = ['/.well-known/ai-catalog.json', '/.well-known/ard.json'] as const

export interface PublisherEntries {
  domain: string
  entries: AiCatalogEntry[]
  /** Documents that could not be read, with the reason; a domain may serve only one of the two. */
  unreadable: Array<{ url: string; reason: string }>
}

async function readDocument(fetchFn: typeof fetch, url: string): Promise<AiCatalogEntry[]> {
  const response = await fetchFn(url)
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const document = (await response.json()) as { entries?: unknown }
  // ARD: a body that parses as an object carrying `entries` is resolved whatever its media type.
  if (!document || typeof document !== 'object' || !Array.isArray(document.entries)) {
    throw new Error('not a document with an entries array')
  }
  return document.entries.filter(
    (entry): entry is AiCatalogEntry => Boolean(entry) && typeof (entry as AiCatalogEntry).identifier === 'string'
  )
}

/** Every entry the domain publishes, once per (identifier, version); the first document read wins a duplicate. */
export async function fetchPublisherEntries(domain: string, fetchFn: typeof fetch): Promise<PublisherEntries> {
  const entries: AiCatalogEntry[] = []
  const unreadable: PublisherEntries['unreadable'] = []
  for (const path of WELL_KNOWN_DOCUMENTS) {
    const url = `https://${domain}${path}`
    try {
      for (const entry of await readDocument(fetchFn, url)) {
        const known = entries.some((seen) => seen.identifier === entry.identifier && seen.version === entry.version)
        if (!known) entries.push(entry)
      }
    } catch (error) {
      unreadable.push({ url, reason: (error as Error).message })
    }
  }
  return { domain, entries, unreadable }
}

/**
 * The publisher's own entry for an identifier and version, from the domain the identifier names.
 * Undefined when the publisher does not list it (any more).
 */
export async function fetchAuthoritativeEntry(
  domain: string,
  identifier: string,
  version: string | undefined,
  fetchFn: typeof fetch
): Promise<{ entry?: AiCatalogEntry; unreadable: PublisherEntries['unreadable'] }> {
  const { entries, unreadable } = await fetchPublisherEntries(domain, fetchFn)
  const entry = entries.find((candidate) => candidate.identifier === identifier && candidate.version === version)
  return { entry, unreadable }
}
