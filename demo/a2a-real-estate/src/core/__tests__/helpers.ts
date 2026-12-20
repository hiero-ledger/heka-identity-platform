/**
 * A seller's published world, built with real Ed25519 keys: the DID document, the Domain Linkage
 * Credential, the signed trust manifest and the files its origin serves. Tests change one thing
 * and expect one verdict.
 */

import { generateKeyPairSync, sign } from 'node:crypto'

import { TypedArrayEncoder } from '@credo-ts/core'
import { vi } from 'vitest'

import { DidDocumentJson } from '../did-document'
import { jcsDigest, sha256Digest } from '../digest'
import { createDomainLinkageCredential, didConfiguration } from '../domain-linkage'
import { Ed25519Signer } from '../jws'
import { LISTINGS_EXTENSION, REGISTRATION_ATTESTATION_TYPE, REGISTRATION_VCT } from '../profiles'
import { signTrustManifest } from '../trust-manifest'
import { AiCatalogEntry, TrustManifest } from '../types'
import { PresentationVerification, VerifierOptions } from '../verify'

export const NOW = new Date('2026-12-20T12:00:00Z')
const HOUR = 3_600_000

export interface TestKey {
  publicKey: Uint8Array
  sign: Ed25519Signer
  multibase: string
  jwk: { kty: 'OKP'; crv: 'Ed25519'; x: string }
}

export function ed25519Key(): TestKey {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const jwk = publicKey.export({ format: 'jwk' }) as { x: string }
  const raw = Uint8Array.from(Buffer.from(jwk.x, 'base64url'))
  return {
    publicKey: raw,
    sign: async (data) => sign(null, data, privateKey),
    // Encoded with Credo's base58, so the decoder under test is checked against another implementation.
    multibase: `z${TypedArrayEncoder.toBase58(Uint8Array.from([0xed, 0x01, ...raw]))}`,
    jwk: { kty: 'OKP', crv: 'Ed25519', x: jwk.x },
  }
}

export const PUBLISHER = 'seller-one.example'
export const ORIGIN = `https://${PUBLISHER}`
export const DID = 'did:hedera:testnet:z6MkSellerOne_0.0.1001'
export const KID = `${DID}#publisher-key`
export const REGISTRAR = 'did:hedera:testnet:z6MkRegistrar_0.0.2001'
export const CARD_URL = `${ORIGIN}/.well-known/agent-card.json`
export const VP_URL = `${ORIGIN}/.well-known/attestations/registration.vp`
export const CONFIGURATION_URL = `${ORIGIN}/.well-known/did-configuration.json`
export const STATUS = { status_list: { idx: 7, uri: 'http://localhost:3100/token-status-lists/list-1' } }

export function didDocument(key: TestKey, overrides: Partial<DidDocumentJson> = {}): DidDocumentJson {
  return {
    id: DID,
    verificationMethod: [
      // The ledger's own key comes first, as on both ledgers; it is not the publisher key.
      {
        id: `${DID}#did-root-key`,
        type: 'Ed25519VerificationKey2020',
        controller: DID,
        publicKeyMultibase: ed25519Key().multibase,
      },
      { id: KID, type: 'Ed25519VerificationKey2020', controller: DID, publicKeyMultibase: key.multibase },
    ],
    assertionMethod: [KID],
    authentication: [KID],
    service: [{ id: `${DID}#linked-domains`, type: 'LinkedDomains', serviceEndpoint: ORIGIN }],
    ...overrides,
  }
}

export interface World {
  key: TestKey
  didDocument: DidDocumentJson
  entry: AiCatalogEntry
  manifest: TrustManifest
  /** Served bytes by URL; a missing URL answers 404. */
  files: Record<string, string | Buffer>
  card: Buffer
  vp: string
  listings: { url: string }
}

/** The manifest the seller signs, before signing. */
export function unsignedManifest(world: Pick<World, 'entry' | 'vp' | 'listings'>): Omit<TrustManifest, 'signature'> {
  return {
    contributor: DID,
    subject: {
      identifier: world.entry.identifier,
      type: world.entry.type,
      digest: world.entry.digest,
      version: world.entry.version,
      extensionDigests: { [LISTINGS_EXTENSION]: jcsDigest(world.listings) },
    },
    attestations: [
      {
        type: REGISTRATION_ATTESTATION_TYPE,
        uri: VP_URL,
        digest: sha256Digest(world.vp),
        description: 'Registered real estate seller',
      },
    ],
  }
}

export function sign1h(world: Pick<World, 'key'>, manifest: Omit<TrustManifest, 'signature'>, kid = KID) {
  return signTrustManifest(manifest, { kid, issuedAt: new Date(NOW.getTime() - HOUR), sign: world.key.sign })
}

export async function domainLinkage(
  key: TestKey,
  overrides: { did?: string; kid?: string; origin?: string; notBefore?: Date; expires?: Date } = {}
) {
  return createDomainLinkageCredential({
    did: overrides.did ?? DID,
    kid: overrides.kid ?? KID,
    origin: overrides.origin ?? ORIGIN,
    notBefore: overrides.notBefore ?? new Date(NOW.getTime() - 24 * HOUR),
    expires: overrides.expires ?? new Date(NOW.getTime() + 365 * 24 * HOUR),
    sign: key.sign,
  })
}

export async function world(): Promise<World> {
  const key = ed25519Key()
  const card = Buffer.from(`${JSON.stringify({ name: 'Seller One sales agent', version: '1.0.0' }, null, 2)}\n`)
  const listings = { url: `${ORIGIN}/listings.json` }
  // The bytes are opaque to the engine: the verifyPresentation stub stands in for the SD-JWT checks.
  const vp = 'eyJhbGciOiJFZERTQSJ9.registration.signature~eyJ0eXAiOiJrYitqd3QifQ.kb.signature\n'
  const entry: AiCatalogEntry = {
    identifier: `urn:air:${PUBLISHER}:house-sales:agent`,
    displayName: 'Seller One sales agent',
    type: 'application/a2a-agent-card+json',
    url: CARD_URL,
    digest: sha256Digest(card),
    version: '1.0.0',
    representativeQueries: ['find a house for sale'],
    extensions: { [LISTINGS_EXTENSION]: listings },
  }
  const manifest = await sign1h({ key }, unsignedManifest({ entry, vp, listings }))
  entry.trustManifests = [manifest]
  return {
    key,
    didDocument: didDocument(key),
    entry,
    manifest,
    card,
    vp,
    listings,
    files: {
      [CONFIGURATION_URL]: JSON.stringify(didConfiguration([await domainLinkage(key)])),
      [CARD_URL]: card,
      [VP_URL]: vp,
    },
  }
}

export function fetchFrom(files: Record<string, string | Buffer | Response>) {
  return vi.fn(async (input: string | URL | Request) => {
    const url = String(input)
    const body = files[url]
    if (body instanceof Response) return body
    if (body === undefined) return new Response('not found', { status: 404 })
    return new Response(typeof body === 'string' ? body : new Uint8Array(body))
  }) as unknown as typeof fetch
}

export function registrationClaims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    vct: REGISTRATION_VCT,
    iss: REGISTRAR,
    legal_name: 'Seller One Realty Ltd',
    registration_number: 'RE-2026-0001',
    cnf: { kid: KID },
    status: STATUS,
    ...overrides,
  }
}

export function validPresentation(
  entry: AiCatalogEntry,
  overrides: { claims?: Record<string, unknown>; keyBinding?: Record<string, unknown> } = {}
): PresentationVerification {
  return {
    valid: true,
    claims: registrationClaims(overrides.claims),
    keyBinding: {
      aud: entry.identifier,
      nonce: entry.digest,
      iat: NOW.getTime() / 1000 - 3600,
      ...overrides.keyBinding,
    },
  }
}

/** Options under which `world` verifies; a test overrides one thing. */
export function options(w: World, overrides: Partial<VerifierOptions> = {}): VerifierOptions {
  return {
    trustedIssuers: [REGISTRAR],
    requiredExtensions: [LISTINGS_EXTENSION],
    now: () => NOW,
    resolveDid: async (did) => {
      if (did === DID) return { didDocument: w.didDocument }
      throw new Error('notFound')
    },
    verifyPresentation: async () => validPresentation(w.entry),
    checkStatus: async () => false,
    fetchFn: fetchFrom(w.files),
    ...overrides,
  }
}
