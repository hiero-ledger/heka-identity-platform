/**
 * A stand-in ARD registry: it crawls the sellers' well-known documents (ARD §5.1, §5.2) and
 * answers `POST /search` (§5.3.2). It is deliberately trust-neutral: it indexes what publishers
 * serve, ranks by relevance only, and the user's agent verifies every entry it acts on.
 *
 * The index is refreshed on a search older than `REGISTRY_REFRESH_SECONDS`, so the registry can
 * start before the sites and pick up a new seed without a restart.
 */

import * as dotenv from 'dotenv'
import express from 'express'

import { AiCatalogEntry } from './core/types'
import { search, SearchError } from './registry/search'
import { SELLERS } from './shared/cast'
import { listenOrExit } from './shared/listen'
import { fetchPublisherEntries } from './shared/publisher-catalog'
import { demoFetch } from './shared/sites-fetch'

dotenv.config()

const PORT = Number(process.env.REGISTRY_PORT ?? 4200)
const SOURCE = process.env.REGISTRY_PUBLIC_URL ?? `http://localhost:${PORT}/`
const REFRESH_MS = Number(process.env.REGISTRY_REFRESH_SECONDS ?? 30) * 1000

const fetchFn = demoFetch()
let index: AiCatalogEntry[] = []
let crawledAt = 0

/** Crawl every publisher; a site that cannot be read keeps none of its entries. */
async function crawl(): Promise<void> {
  const crawled = await Promise.all(SELLERS.map((seller) => fetchPublisherEntries(seller.domain, fetchFn)))
  index = crawled.flatMap(({ entries }) => entries)
  crawledAt = Date.now()
  for (const { domain, entries, unreadable } of crawled) {
    const problems = unreadable.map(({ url, reason }) => `${url}: ${reason}`).join('; ')
    console.log(
      `[registry] ${domain}: ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}${problems ? ` (${problems})` : ''}`
    )
  }
}

const app = express()
app.disable('x-powered-by')
app.use(express.json())

app.post('/search', async (req, res) => {
  try {
    if (Date.now() - crawledAt > REFRESH_MS) await crawl()
    res.json(search(index, req.body ?? {}, SOURCE))
  } catch (error) {
    if (error instanceof SearchError) res.status(400).json({ error: 'invalid_request', message: error.message })
    else res.status(500).json({ error: 'internal_error', message: (error as Error).message })
  }
})

app.post('/refresh', async (_req, res) => {
  await crawl()
  res.json({ entries: index.length, crawledAt: new Date(crawledAt).toISOString() })
})

listenOrExit(app, PORT, 'registry', () => {
  console.log(`[registry] ARD search on http://localhost:${PORT}/search (relevance only, not trust)`)
})
