/**
 * The publishers' own DIDs: one per seller, on the run's ledger, held by the seller itself.
 *
 * A seller's DID is the contributor of the trust manifest in its catalog entry, and its key signs
 * what the seller publishes under it: the manifest, the presentation of its registration and the
 * Domain Linkage Credential. The Identity Service offers no "sign these bytes" call, so the DID
 * cannot live in a Heka wallet; it lives in this agent's own store, which outlives the process
 * because a lost key could never update the DID again.
 *
 * Each DID gets, besides the ledger's own key, an Ed25519 key for signing (`#publisher-key`, assertion
 * and authentication) and a `LinkedDomains` service naming the seller's origin: the DID's half of
 * DIF Well-Known DID Configuration. The origin's half (`/.well-known/did-configuration.json`) is
 * published with the seller's site.
 */

import {
  Agent,
  ConsoleLogger,
  DidDocument,
  DidDocumentService,
  getEd25519VerificationKey2020,
  JsonTransformer,
  Kms,
  LogLevel,
} from '@credo-ts/core'
import { AskarModule } from '@credo-ts/askar'
import { agentDependencies } from '@credo-ts/node'
import { OpenId4VcModule } from '@credo-ts/openid4vc'
import { askarNodeJS } from '@openwallet-foundation/askar-nodejs'

import { Ed25519Signer } from '../core/jws'
import { persistentSqliteStore } from './askar-store'
import { Ledger, ledgerModules } from './ledger'

// Not `#key-1`: Indy Besu's owner key is `#KEY-1`, and two fragments that differ only in case are two keys
// that read as one.
export const PUBLISHER_KEY_FRAGMENT = '#publisher-key'
export const LINKED_DOMAINS_FRAGMENT = '#linked-domains'

const ED25519_2020_CONTEXT = 'https://w3id.org/security/suites/ed25519-2020/v1'

export interface PublisherDid {
  did: string
  /** The signing key in this agent's KMS. */
  kmsKeyId: string
  /** `<did>#publisher-key`: what a JWS names as its `kid`. */
  verificationMethodId: string
  /** The origin the `LinkedDomains` service names. */
  origin: string
}

export function createPublisherAgent(ledger: Ledger, storePath: string) {
  return new Agent({
    config: {
      logger: new ConsoleLogger(process.env.CREDO_LOG_DEBUG === '1' ? LogLevel.Debug : LogLevel.Error),
      allowInsecureHttpUrls: true,
    },
    dependencies: agentDependencies,
    modules: {
      // A development key: the store protects the publishers' DID keys of a demo, nothing else.
      askar: new AskarModule({
        askar: askarNodeJS,
        store: persistentSqliteStore('publishers', 'a2a-real-estate-publishers', storePath),
      }),
      // The seller claims its registration from the registrar as holder, bound to its own key.
      openid4vc: new OpenId4VcModule(),
      ...ledgerModules(ledger, { write: true }),
    },
  })
}

export type PublisherAgent = ReturnType<typeof createPublisherAgent>

/** Create a publisher's DID with its signing key and its `LinkedDomains` service. */
export async function createPublisherDid(agent: PublisherAgent, ledger: Ledger, origin: string): Promise<PublisherDid> {
  const created = await agent.dids.create(
    ledger.network === 'hederaTestnet'
      ? { method: 'hedera', options: { network: ledger.hedera.network } }
      : { method: 'indybesu', options: { network: ledger.indyBesu.didNetwork } }
  )
  if (created.didState.state !== 'finished' || !created.didState.did) {
    throw new Error(`creating the publisher DID failed: ${failureReason(created.didState)}`)
  }
  const did = created.didState.did

  const { keyId, publicJwk } = await agent.kms.createKey({ type: { kty: 'OKP', crv: 'Ed25519' } })
  const jwk = Kms.PublicJwk.fromPublicJwk(publicJwk)
  if (!jwk.is(Kms.Ed25519PublicJwk)) throw new Error('the KMS returned a key that is not Ed25519')
  const keys = [{ kmsKeyId: keyId, didDocumentRelativeKeyId: PUBLISHER_KEY_FRAGMENT }]

  // The two registrars take an update differently, as in the Identity Service: Hedera adds entries
  // (one HCS message each), Indy Besu replaces the whole document and keeps its owner key first.
  const updated =
    ledger.network === 'hederaTestnet'
      ? await addToHederaDid(agent, did, jwk, origin, keys)
      : await setIndyBesuDid(agent, did, jwk, origin, keys)
  if (updated.didState.state !== 'finished') {
    throw new Error(`adding the signing key and LinkedDomains to ${did} failed: ${failureReason(updated.didState)}`)
  }

  return { did, kmsKeyId: keyId, verificationMethodId: `${did}${PUBLISHER_KEY_FRAGMENT}`, origin }
}

/**
 * Signs with a publisher's key in this agent's KMS: what the seller publishes under its DID (the
 * trust manifest, the Domain Linkage Credential). The private key never leaves the store.
 */
export function publisherSigner(agent: PublisherAgent, kmsKeyId: string): Ed25519Signer {
  return async (data) => (await agent.kms.sign({ keyId: kmsKeyId, algorithm: 'EdDSA', data })).signature
}

type Ed25519Jwk = Kms.PublicJwk<Kms.Ed25519PublicJwk>

function addToHederaDid(
  agent: PublisherAgent,
  did: string,
  publicJwk: Ed25519Jwk,
  origin: string,
  keys: Array<{ kmsKeyId: string; didDocumentRelativeKeyId: string }>
) {
  const verificationMethod = getEd25519VerificationKey2020({ id: PUBLISHER_KEY_FRAGMENT, controller: did, publicJwk })
  return agent.dids.update({
    did,
    didDocumentOperation: 'addToDidDocument',
    didDocument: new DidDocument({
      id: did,
      verificationMethod: [verificationMethod],
      assertionMethod: [verificationMethod],
      authentication: [verificationMethod],
      service: [
        new DidDocumentService({ id: LINKED_DOMAINS_FRAGMENT, type: 'LinkedDomains', serviceEndpoint: origin }),
      ],
    }),
    secret: { keys },
  })
}

async function setIndyBesuDid(
  agent: PublisherAgent,
  did: string,
  publicJwk: Ed25519Jwk,
  origin: string,
  keys: Array<{ kmsKeyId: string; didDocumentRelativeKeyId: string }>
) {
  const { didDocument } = await agent.dids.resolve(did)
  if (!didDocument) throw new Error(`${did} does not resolve right after its creation`)

  const json = JsonTransformer.toJSON(didDocument) as Record<string, unknown>
  const verificationMethod = getEd25519VerificationKey2020({
    id: `${did}${PUBLISHER_KEY_FRAGMENT}`,
    controller: did,
    publicJwk,
  })
  const list = (name: string) => (json[name] as unknown[] | undefined) ?? []
  // Appended: the owner key must stay the first verification method, unchanged.
  json.verificationMethod = [...list('verificationMethod'), JsonTransformer.toJSON(verificationMethod)]
  json.assertionMethod = [...list('assertionMethod'), verificationMethod.id]
  json.authentication = [...list('authentication'), verificationMethod.id]
  json.service = [
    ...list('service'),
    { id: `${did}${LINKED_DOMAINS_FRAGMENT}`, type: 'LinkedDomains', serviceEndpoint: origin },
  ]
  const contexts = [json['@context'] ?? []].flat() as string[]
  if (!contexts.includes(ED25519_2020_CONTEXT)) json['@context'] = [...contexts, ED25519_2020_CONTEXT]

  return agent.dids.update({
    did,
    didDocumentOperation: 'setDidDocument',
    didDocument: JsonTransformer.fromJSON(json, DidDocument),
    secret: { keys },
  })
}

function failureReason(state: { state: string; reason?: string }): string {
  return state.state === 'failed' && state.reason ? state.reason : `registration state ${state.state}`
}
