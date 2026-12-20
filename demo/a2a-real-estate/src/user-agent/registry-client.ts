/**
 * The user's agent as a client of an ARD registry: one `POST /search` (ARD v1.0 §5.3.2) for seller
 * agents, filtered to A2A agent cards.
 *
 * A result is a pointer, not a trust statement: its identifier and version name the publisher's
 * authoritative entry, which the agent reads from the publisher and verifies itself. The score is
 * relevance only.
 */

import { SearchResult } from '../registry/search'

/** What the user's agent asks the registry for; the registry ranks entries by their representative queries. */
export const SELLER_AGENT_QUERY = 'find a house for sale'

export const A2A_AGENT_CARD_TYPE = 'application/a2a-agent-card+json'

export function registryUrlFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  return env.REGISTRY_URL ?? `http://localhost:${env.REGISTRY_PORT ?? 4200}/`
}

export async function searchRegistry(
  registryUrl: string,
  text: string,
  fetchFn: typeof fetch = fetch
): Promise<SearchResult[]> {
  const response = await fetchFn(new URL('search', registryUrl), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: { text, filter: { type: [A2A_AGENT_CARD_TYPE] } } }),
  })
  if (!response.ok) throw new Error(`registry search failed: HTTP ${response.status} ${await response.text()}`)
  const body = (await response.json()) as { results?: unknown }
  if (!Array.isArray(body.results)) throw new Error('the registry answered without a results array')
  // Only results that can name an authoritative entry; everything else in them is display data.
  return body.results.filter(
    (result): result is SearchResult => Boolean(result) && typeof (result as SearchResult).identifier === 'string'
  )
}
