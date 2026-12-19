/**
 * Checks the platform the demo runs on, before `yarn seed` depends on it: every party gets an access
 * token from the OIDC provider and the Identity Service accepts it (each in its own wallet), the
 * Identity Service creates DIDs with the run's ledger method, and on Indy Besu the node answers.
 *
 * Usage: yarn check:platform
 */

import * as dotenv from 'dotenv'

import { HEKA_PARTIES } from '../shared/heka-auth'
import { identityServiceFor } from '../shared/identity-service'
import { ledgerFromEnv } from '../shared/ledger'

dotenv.config()

/** The claims the Identity Service reads from a token, decoded without verifying: this is a diagnosis. */
function claimsOf(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString()) as Record<string, unknown>
}

async function main() {
  const ledger = ledgerFromEnv()
  let failures = 0
  console.log(`ledger: ${ledger.network} (did:${ledger.didMethod})`)

  if (ledger.network === 'indybesu') {
    try {
      const response = await fetch(ledger.indyBesu.nodeAddress, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', method: 'eth_chainId', params: [], id: 1 }),
        signal: AbortSignal.timeout(5_000),
      })
      const chainId = Number(((await response.json()) as { result?: string }).result)
      const ok = chainId === ledger.indyBesu.chainId
      if (!ok) failures++
      console.log(
        `  node ${ledger.indyBesu.nodeAddress}: chain ${chainId}${ok ? '' : ` (expected ${ledger.indyBesu.chainId})`}`
      )
    } catch (error) {
      failures++
      console.log(`  node ${ledger.indyBesu.nodeAddress}: unreachable (${(error as Error).message})`)
    }
  }

  for (const party of HEKA_PARTIES) {
    const identityService = identityServiceFor(party)
    try {
      const claims = claimsOf(await identityService.accessToken())
      const dids = await identityService.ownDids()
      console.log(
        `  ${party.padEnd(13)} ${String(claims.roles)} of ${String(claims.org_id)}: accepted, ${dids.length} DID(s)`
      )
      if (party === HEKA_PARTIES[0]) {
        const methods = await identityService.didMethods()
        if (!methods.includes(ledger.didMethod)) {
          failures++
          console.log(`  the Identity Service creates ${methods.join(', ')} DIDs, not did:${ledger.didMethod}`)
        }
      }
    } catch (error) {
      failures++
      const detail = (error as { response?: { status?: number } }).response?.status
      console.log(`  ${party.padEnd(13)} refused: ${detail ? `HTTP ${detail}` : (error as Error).message}`)
    }
  }

  console.log(failures ? `RESULT: FAIL (${failures})` : 'RESULT: PASS')
  if (failures) process.exit(1)
}

main().catch((error) => {
  console.error('[check:platform] FATAL', error?.message ?? error)
  process.exit(1)
})
