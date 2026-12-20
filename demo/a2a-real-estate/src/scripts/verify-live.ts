/**
 * Run the verification engine against the live publisher sites — the end-to-end acceptance check.
 *
 * Expects `yarn seed` to have run and `yarn sites` to be serving. Prints one verdict per
 * published entry, with the options the user agent verifies with.
 *
 * Run: yarn verify:live
 */

import * as dotenv from 'dotenv'

import { LISTINGS_EXTENSION } from '../core/profiles'
import { AiCatalog } from '../core/types'
import { verifyEntry } from '../core/verify'
import { createVerifierAgent, verifierDependencies } from '../shared/credential-verifier'
import { ACME_DOMAIN, PRO_DOMAIN } from '../shared/demo-config'
import { loadState } from '../seed/state'

dotenv.config()

const SITES_PORT = process.env.SITES_PORT ?? '443'
const suffix = SITES_PORT === '443' ? '' : `:${SITES_PORT}`

/** The demo serves TLS with a self-signed development certificate. */
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'

async function fetchCatalog(domain: string): Promise<AiCatalog> {
  const response = await fetch(`https://${domain}${suffix}/.well-known/ai-catalog.json`)
  if (!response.ok) throw new Error(`catalog fetch failed for ${domain}: HTTP ${response.status}`)
  return (await response.json()) as AiCatalog
}

async function main() {
  const state = loadState()
  if (!state.issuerDid) throw new Error('no seed state — run `yarn seed` first')

  console.log(`trusted registrar (this user agent's anchor): ${state.issuerDid}\n`)

  const agent = createVerifierAgent()
  await agent.initialize()

  try {
    const options = {
      trustedIssuers: [state.issuerDid],
      requiredExtensions: [LISTINGS_EXTENSION],
      ...verifierDependencies(agent),
    }

    for (const domain of [ACME_DOMAIN, PRO_DOMAIN]) {
      const catalog = await fetchCatalog(domain)
      console.log(`${domain} — ${catalog.entries.length} entr${catalog.entries.length === 1 ? 'y' : 'ies'}`)

      for (const entry of catalog.entries) {
        const result = await verifyEntry(entry, options)
        console.log(`  ${result.verdict.padEnd(22)}  ${entry.displayName ?? entry.identifier}`)
        console.log(
          `  ${' '.repeat(22)}  ${result.evidence.failureDetail ?? `registered as ${result.evidence.registration?.legalName}`}`
        )
      }
      console.log()
    }
  } finally {
    await agent.shutdown()
  }
}

main().catch((error) => {
  console.error('[verify:live] FATAL', error?.message ?? error)
  process.exit(1)
})
