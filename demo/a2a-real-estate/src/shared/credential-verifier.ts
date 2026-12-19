/**
 * Credo-backed implementations of the verification engine's external capabilities:
 * resolving did:hedera and verifying SD-JWT VC signatures.
 *
 * Kept out of src/core so the decision logic stays dependency-light and unit-testable.
 */

import { Agent, ConsoleLogger, DidsModule, LogLevel } from '@credo-ts/core'
import { AskarModule } from '@credo-ts/askar'
import { HederaDidResolver, HederaModule } from '@credo-ts/hedera'
import { agentDependencies } from '@credo-ts/node'
import { askarNodeJS } from '@openwallet-foundation/askar-nodejs'

import { SdJwtVerification, VerifierDependencies } from '../core/verify'
import { ephemeralSqliteStore } from './askar-store'
import { hederaNetworksFromEnv } from './holder'

export type VerifierAgent = Agent<{ askar: AskarModule; hedera: HederaModule; dids: DidsModule }>

export function createVerifierAgent(label = 'trust-lens-verifier'): VerifierAgent {
  return new Agent({
    config: {
      logger: new ConsoleLogger(process.env.CREDO_LOG_DEBUG === '1' ? LogLevel.Debug : LogLevel.Error),
      allowInsecureHttpUrls: true,
    },
    dependencies: agentDependencies,
    modules: {
      askar: new AskarModule({
        askar: askarNodeJS,
        store: ephemeralSqliteStore(label, 'trust-lens-verifier'),
      }),
      hedera: new HederaModule({ networks: hederaNetworksFromEnv() }),
      dids: new DidsModule({ resolvers: [new HederaDidResolver()] }),
    },
  })
}

/**
 * Adapt a running agent into the dependencies the engine expects.
 * DID documents are cached per process — resolution hits the ledger and entries are re-verified
 * often, but revocation is never cached (it is live state, checked on every verdict).
 */
export function verifierDependencies(agent: VerifierAgent): VerifierDependencies {
  const didCache = new Map<string, { id: string }>()

  return {
    async resolveDid(did: string) {
      const cached = didCache.get(did)
      if (cached) return cached

      const result = await agent.dids.resolve(did)
      if (!result.didDocument) {
        throw new Error(result.didResolutionMetadata?.error ?? 'no DID document returned')
      }

      const resolved = { id: result.didDocument.id }
      didCache.set(did, resolved)
      return resolved
    },

    async verifySdJwt(compact: string): Promise<SdJwtVerification> {
      try {
        // The status is the engine's last step (checkStatus below), so a revoked credential is still
        // checked for issuer and subject first and its verdict says what is wrong with it.
        const result = await agent.sdJwtVc.verify({ compactSdJwtVc: compact, disableStatusValidation: true })

        if (!result.isValid) {
          return { valid: false, error: describeVerificationError(result) }
        }

        const payload = (result.sdJwtVc?.prettyClaims ?? result.sdJwtVc?.payload) as SdJwtVerification['payload']
        return { valid: true, issuer: payload?.iss, payload }
      } catch (error) {
        return { valid: false, error: error instanceof Error ? error.message : String(error) }
      }
    },

    async checkStatus(compact: string): Promise<boolean> {
      // Credo fetches the status list token from the credential's `status` claim, verifies it with
      // the issuer's key (Heka signs the list with the credential's key) and reads the entry. The
      // signature was checked already; this call is about the status only.
      const result = await agent.sdJwtVc.verify({ compactSdJwtVc: compact })
      if (result.isValid) return false
      const message = describeVerificationError(result)
      // @sd-jwt/sd-jwt-vc reports a non-zero entry as "Status is not valid". Anything else is a list
      // that could not be fetched or verified: thrown, so the engine refuses rather than assumes.
      if (message.includes('Status is not valid')) return true
      throw new Error(message)
    },
  }
}

function describeVerificationError(result: unknown): string {
  const error = (result as { error?: { message?: string } })?.error
  return error?.message ?? 'SD-JWT verification failed'
}
