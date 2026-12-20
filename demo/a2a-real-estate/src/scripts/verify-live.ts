/**
 * The end-to-end check of discovery and verification, on the running registry and sites:
 * search the registry as the user's agent does, read each result's authoritative entry from its
 * publisher, verify it, and compare with the cast. The suspended seller is REVOKED; every other
 * seller is VERIFIED, with its signed listings URL.
 *
 * Expects `yarn seed`, `yarn sites` and `yarn registry`, all on the same `CHAIN_NETWORK`.
 *
 * Run: yarn verify:live
 */

import * as dotenv from 'dotenv'

import { LISTINGS_EXTENSION } from '../core/profiles'
import { Verdict } from '../core/types'
import { urnPublisherDomain, verifyEntry } from '../core/verify'
import { SearchResult } from '../registry/search'
import { loadState } from '../seed/state'
import { REGISTRAR, SELLERS } from '../shared/cast'
import { createVerifierAgent, verifierDependencies } from '../shared/credential-verifier'
import { fetchAuthoritativeEntry } from '../shared/publisher-catalog'
import { demoFetch } from '../shared/sites-fetch'

dotenv.config()

const REGISTRY_URL = process.env.REGISTRY_URL ?? `http://localhost:${process.env.REGISTRY_PORT ?? 4200}/`
const QUERY = 'find a house for sale'

async function searchRegistry(fetchFn: typeof fetch): Promise<SearchResult[]> {
  const response = await fetchFn(new URL('search', REGISTRY_URL), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: { text: QUERY, filter: { type: ['application/a2a-agent-card+json'] } } }),
  })
  if (!response.ok) throw new Error(`registry search failed: HTTP ${response.status} ${await response.text()}`)
  return ((await response.json()) as { results: SearchResult[] }).results
}

async function main() {
  const state = loadState()
  if (!state.registrarDid) throw new Error('no seed state for this CHAIN_NETWORK: run `yarn seed`')
  console.log(`trusted registrar: ${REGISTRAR.name}, ${state.registrarDid}`)

  const fetchFn = demoFetch()
  const results = await searchRegistry(fetchFn)
  console.log(`registry: ${results.length} results for "${QUERY}" (scores are relevance, not trust)\n`)

  const agent = createVerifierAgent()
  await agent.initialize()
  const failures: string[] = []
  try {
    const options = {
      trustedIssuers: [state.registrarDid],
      requiredExtensions: [LISTINGS_EXTENSION],
      ...verifierDependencies(agent),
      fetchFn,
    }

    for (const seller of SELLERS) {
      const expected = seller.suspended ? Verdict.Revoked : Verdict.Verified
      const found = results.find((item) => urnPublisherDomain(item.identifier) === seller.domain)
      if (!found) {
        failures.push(`${seller.name}: not in the search results`)
        console.log(`  ${'MISSING'.padEnd(22)}  ${seller.name}\n`)
        continue
      }

      const { entry, unreadable } = await fetchAuthoritativeEntry(
        seller.domain,
        found.identifier,
        found.version,
        fetchFn
      )
      if (!entry) {
        failures.push(`${seller.name}: ${found.identifier} is not in the publisher's catalog`)
        console.log(
          `  ${'NOT_PUBLISHED'.padEnd(22)}  ${seller.name}  ${unreadable.map((item) => item.reason).join('; ')}\n`
        )
        continue
      }

      const result = await verifyEntry(entry, options)
      const ok = result.verdict === expected
      if (!ok) failures.push(`${seller.name}: ${result.verdict}, expected ${expected}`)
      console.log(
        `  ${result.verdict.padEnd(22)}  ${seller.name} (score ${found.score})${ok ? '' : `  expected ${expected}`}`
      )
      const evidence = result.evidence
      if (result.verdict === Verdict.Verified) {
        const listings = result.authenticatedExtensions?.[LISTINGS_EXTENSION] as { url?: string } | undefined
        console.log(
          `  ${' '.repeat(22)}  registered: ${evidence.registration?.legalName} (${evidence.registration?.registrationNumber})`
        )
        console.log(`  ${' '.repeat(22)}  publisher:  ${evidence.contributor} via ${evidence.linkedOrigin}`)
        console.log(`  ${' '.repeat(22)}  listings:   ${listings?.url}`)
      } else {
        const failed = evidence.checks.at(-1)
        console.log(`  ${' '.repeat(22)}  ${failed?.check}: ${evidence.failureDetail}`)
      }
      console.log()
    }
  } finally {
    await agent.shutdown()
  }

  if (failures.length) {
    console.log(`RESULT: FAIL\n  ${failures.join('\n  ')}`)
    process.exit(1)
  }
  console.log('RESULT: PASS — every registered seller verifies, the suspended one is refused')
}

main().catch((error) => {
  console.error('[verify:live] FATAL', error?.message ?? error)
  process.exit(1)
})
