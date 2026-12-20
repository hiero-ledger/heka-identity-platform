/**
 * Credo-backed implementations of the verification engine's external capabilities: resolving DIDs
 * of the run's ledger, and verifying SD-JWT VC presentations and their token status.
 *
 * Kept out of src/core so the decision logic stays dependency-light and unit-testable. What is
 * decided here is cryptography only; which key, audience, nonce and issuer are acceptable is the
 * engine's rule (src/core/verify.ts).
 */

import { Agent, ConsoleLogger, JsonTransformer, LogLevel } from '@credo-ts/core'
import { AskarModule } from '@credo-ts/askar'
import { agentDependencies } from '@credo-ts/node'
import { askarNodeJS } from '@openwallet-foundation/askar-nodejs'

import { DidDocumentJson } from '../core/did-document'
import { decodeSdJwtPresentation } from '../core/sd-jwt'
import { PresentationVerification, VerifierDependencies } from '../core/verify'
import { ephemeralSqliteStore } from './askar-store'
import { Ledger, ledgerFromEnv, ledgerModules } from './ledger'

export type VerifierAgent = Agent<{ askar: AskarModule }>

/** Resolves and verifies only: it writes nothing to the ledger, so it holds no endorser key. */
export function createVerifierAgent(label = 'user-agent-verifier', ledger: Ledger = ledgerFromEnv()): VerifierAgent {
  return new Agent({
    config: {
      logger: new ConsoleLogger(process.env.CREDO_LOG_DEBUG === '1' ? LogLevel.Debug : LogLevel.Error),
      allowInsecureHttpUrls: true,
    },
    dependencies: agentDependencies,
    modules: {
      askar: new AskarModule({
        askar: askarNodeJS,
        store: ephemeralSqliteStore(label, 'user-agent-verifier'),
      }),
      ...ledgerModules(ledger, { write: false }),
    },
  }) as unknown as VerifierAgent
}

/**
 * Adapt a running agent into the dependencies the engine expects. Nothing is served from a cache:
 * the publisher profile verifies against the DID document as it resolves now, and revocation is
 * read now.
 */
export function verifierDependencies(agent: VerifierAgent): VerifierDependencies {
  return {
    async resolveDid(did: string) {
      // Credo caches resolutions for five minutes by default (did:hedera allows it, Indy Besu does
      // not), which would hide a rotated key, a removed LinkedDomains service or a deactivation.
      const result = await agent.dids.resolve(did, { useCache: false })
      if (!result.didDocument) {
        throw new Error(
          result.didResolutionMetadata?.message ?? result.didResolutionMetadata?.error ?? 'no DID document'
        )
      }
      return {
        didDocument: JsonTransformer.toJSON(result.didDocument) as DidDocumentJson,
        deactivated: result.didDocumentMetadata?.deactivated === true,
      }
    },

    async verifyPresentation(compact: string): Promise<PresentationVerification> {
      let keyBinding: Record<string, unknown> | undefined
      try {
        keyBinding = decodeSdJwtPresentation(compact).keyBinding?.payload
      } catch (error) {
        return { valid: false, error: `not an SD-JWT presentation: ${(error as Error).message}` }
      }
      // Credo verifies the key-binding JWT only when it is given a non-empty nonce, so an empty or
      // missing one has to be refused here rather than pass unverified.
      if (!keyBinding) return { valid: false, error: 'the presentation has no key-binding JWT' }
      const { aud, nonce } = keyBinding
      if (typeof aud !== 'string' || !aud || typeof nonce !== 'string' || !nonce) {
        return { valid: false, error: 'the key-binding JWT has no aud or no nonce' }
      }

      try {
        // Credo is given the presentation's own aud and nonce: it checks the signatures, the validity
        // window and sd_hash, and the engine then decides whether those values are the expected ones.
        // The status is checked separately (checkStatus), as the engine's last step.
        const result = await agent.sdJwtVc.verify({
          compactSdJwtVc: compact,
          keyBinding: { audience: aud, nonce },
          disableStatusValidation: true,
        })
        if (!result.isValid) return { valid: false, error: describeVerificationError(result) }
        return {
          valid: true,
          claims: result.sdJwtVc.prettyClaims as Record<string, unknown>,
          keyBinding: result.sdJwtVc.kbJwt?.payload as Record<string, unknown> | undefined,
        }
      } catch (error) {
        return { valid: false, error: error instanceof Error ? error.message : String(error) }
      }
    },

    async checkStatus(compact: string): Promise<boolean> {
      // Credo fetches the status list token from the credential's `status` claim, verifies it with
      // the issuer's key (Heka signs the list with the credential's key) and reads the entry. The
      // signatures were checked already; this call is about the status only. Without a nonce Credo
      // does not look at the key-binding JWT.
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
