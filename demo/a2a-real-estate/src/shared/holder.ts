/**
 * OID4VCI holder side.
 *
 * Heka Identity Service issues credentials only through OID4VCI offers; there is no "sign this
 * credential and hand me the bytes" endpoint. So whoever needs a credential claims an offer:
 * the seed claims each seller's registration with the seller's own key (the publishers' agent,
 * src/shared/publisher-did.ts), and the simulated holder claims the user's credential with a
 * throwaway key. The result is the compact SD-JWT as issued, without a key-binding JWT; that is
 * added when presenting.
 */

import { Agent, ConsoleLogger, DidKey, Kms, LogLevel, SdJwtVcRecord } from '@credo-ts/core'
import { agentDependencies } from '@credo-ts/node'
import { AskarModule } from '@credo-ts/askar'
import { OpenId4VcModule } from '@credo-ts/openid4vc'
import { askarNodeJS } from '@openwallet-foundation/askar-nodejs'

import { ephemeralSqliteStore } from './askar-store'
import { Ledger, ledgerFromEnv, ledgerModules } from './ledger'

export type HolderAgent = Agent<{ openid4vc: OpenId4VcModule }>

export function createHolderAgent(label = 'seed-holder', ledger: Ledger = ledgerFromEnv()): HolderAgent {
  return new Agent({
    config: {
      logger: new ConsoleLogger(process.env.CREDO_LOG_DEBUG === '1' ? LogLevel.Debug : LogLevel.Error),
      allowInsecureHttpUrls: true,
    },
    dependencies: agentDependencies,
    modules: {
      askar: new AskarModule({
        askar: askarNodeJS,
        store: ephemeralSqliteStore(label, 'seed-holder'),
      }),
      openid4vc: new OpenId4VcModule(),
      // Credo verifies the issuer signature as part of claiming, so the holder must be able
      // to resolve the issuer's DID on the run's ledger.
      ...ledgerModules(ledger, { write: false }),
    },
  }) as unknown as HolderAgent
}

/**
 * Claim a credential offer (pre-authorized code flow) and return the compact credential.
 *
 * With `didUrl`, the credential is bound to that key of a DID this agent created (the issuer puts
 * it in `cnf.kid`); otherwise to a new did:key. The offer URI must be reachable from this process.
 */
export async function claimCredentialOffer(
  agent: HolderAgent,
  credentialOffer: string,
  options: { didUrl?: string } = {}
): Promise<string> {
  const resolved = await agent.openid4vc.holder.resolveCredentialOffer(credentialOffer)
  const accessToken = await agent.openid4vc.holder.requestToken({ resolvedCredentialOffer: resolved })

  const { credentials } = await agent.openid4vc.holder.requestCredentials({
    resolvedCredentialOffer: resolved,
    ...accessToken,
    credentialConfigurationIds: resolved.credentialOfferPayload.credential_configuration_ids,
    verifyCredentialStatus: false,
    credentialBindingResolver: async ({
      proofTypes,
    }: {
      proofTypes: { jwt?: { supportedSignatureAlgorithms: string[] } }
    }) => {
      if (!proofTypes.jwt) throw new Error('issuer requires a proof type this holder does not support')
      if (options.didUrl) return { method: 'did', didUrls: [options.didUrl] }

      const algorithm = proofTypes.jwt.supportedSignatureAlgorithms[0]
      const created = await agent.kms.createKeyForSignatureAlgorithm({ algorithm } as never)
      const publicJwk = Kms.PublicJwk.fromUnknown(created.publicJwk)

      const didResult = await agent.dids.create({ method: 'key', options: { keyId: publicJwk.keyId } } as never)
      if (didResult.didState.state !== 'finished') throw new Error('holder DID creation failed')

      const didKey = DidKey.fromDid(didResult.didState.did as string)
      return { method: 'did', didUrls: [`${didKey.did}#${didKey.publicJwk.fingerprint}`] }
    },
  } as never)

  const compact = extractCompactCredential(credentials)
  if (!compact) {
    throw new Error(`could not extract a compact credential from the issuer response`)
  }
  return compact
}

/**
 * Put a claimed credential into the holder's wallet.
 *
 * Claiming an offer returns the credential; it does not file it. Anything that later has to
 * *present* the credential (as opposed to just hosting its bytes) needs it stored, or credential
 * selection finds nothing.
 */
export async function storeCredential(agent: HolderAgent, compactSdJwtVc: string): Promise<void> {
  const record = new SdJwtVcRecord({ credentialInstances: [{ compactSdJwtVc }] } as never)
  await agent.sdJwtVc.store({ record } as never)
}

/** Credo's response shape varies by version/format; dig out the compact SD-JWT string. */
function extractCompactCredential(credentials: unknown): string | undefined {
  const visit = (node: unknown, depth = 0): string | undefined => {
    if (depth > 6 || node == null) return undefined
    if (typeof node === 'string') return node.includes('~') || node.split('.').length === 3 ? node : undefined
    if (Array.isArray(node)) {
      for (const item of node) {
        const found = visit(item, depth + 1)
        if (found) return found
      }
      return undefined
    }
    if (typeof node === 'object') {
      const record = node as Record<string, unknown>
      for (const key of ['compact', 'compactSdJwtVc', 'credential', 'credentials']) {
        if (key in record) {
          const found = visit(record[key], depth + 1)
          if (found) return found
        }
      }
      for (const value of Object.values(record)) {
        const found = visit(value, depth + 1)
        if (found) return found
      }
    }
    return undefined
  }

  return visit(credentials)
}
