/**
 * The Credo adapter against a real, offline agent: did:key DIDs, an SD-JWT VC signed and presented
 * with a key-binding JWT, and signatures from the KMS. No ledger, no network.
 */

import { Agent, ConsoleLogger, Kms, LogLevel } from '@credo-ts/core'
import { AskarModule } from '@credo-ts/askar'
import { agentDependencies } from '@credo-ts/node'
import { askarNodeJS } from '@openwallet-foundation/askar-nodejs'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { assertionKey, DidDocumentJson } from '../../core/did-document'
import { PUBLISHER_PROFILE, REGISTRATION_VCT } from '../../core/profiles'
import { signTrustManifest, verifyManifestSignature } from '../../core/trust-manifest'
import { ephemeralSqliteStore } from '../askar-store'
import { verifierDependencies, VerifierAgent } from '../credential-verifier'
import { publisherSigner, PublisherAgent } from '../publisher-did'

const AUDIENCE = 'urn:air:seller-one.example:house-sales:agent'
const NONCE = `sha256:${'ab'.repeat(32)}`

let agent: VerifierAgent

async function createDidKey(): Promise<{ did: string; kid: string }> {
  const created = await agent.dids.create({
    method: 'key',
    options: { createKey: { type: { kty: 'OKP', crv: 'Ed25519' } } },
  })
  const did = created.didState.did as string
  const kid = created.didState.didDocument?.verificationMethod?.[0].id as string
  return { did, kid }
}

/** Replace a key-binding JWT payload member, keeping the signature: a tampered presentation. */
function withKeyBindingMember(presentation: string, member: string, value: unknown): string {
  const segments = presentation.split('~')
  const [header, payload, signature] = segments[segments.length - 1].split('.')
  const changed = { ...JSON.parse(Buffer.from(payload, 'base64url').toString()), [member]: value }
  segments[segments.length - 1] = `${header}.${Buffer.from(JSON.stringify(changed)).toString('base64url')}.${signature}`
  return segments.join('~')
}

beforeAll(async () => {
  agent = new Agent({
    config: { logger: new ConsoleLogger(LogLevel.Off) },
    dependencies: agentDependencies,
    modules: {
      askar: new AskarModule({ askar: askarNodeJS, store: ephemeralSqliteStore('credential-verifier-test', 'test') }),
    },
  }) as unknown as VerifierAgent
  await agent.initialize()
})

afterAll(async () => {
  await agent?.shutdown()
})

describe('verifyPresentation', () => {
  let issued: string
  let holderKid: string
  let issuerDid: string

  beforeAll(async () => {
    const issuer = await createDidKey()
    const holder = await createDidKey()
    issuerDid = issuer.did
    holderKid = holder.kid
    const credential = await agent.sdJwtVc.sign({
      issuer: { method: 'did', didUrl: issuer.kid },
      holder: { method: 'did', didUrl: holder.kid },
      payload: { vct: REGISTRATION_VCT, legal_name: 'Seller One Realty Ltd', registration_number: 'RE-2026-0001' },
      disclosureFrame: { _sd: [] },
    })
    issued = credential.compact
  })

  const present = (nonce = NONCE) =>
    agent.sdJwtVc.present({
      sdJwtVc: issued,
      presentationFrame: {},
      verifierMetadata: { audience: AUDIENCE, nonce, issuedAt: Math.floor(Date.now() / 1000) },
    })

  it('verifies a presentation and returns its claims and key-binding payload for the engine to judge', async () => {
    const result = await verifierDependencies(agent).verifyPresentation(await present())
    expect(result.valid).toBe(true)
    expect(result.claims).toMatchObject({
      vct: REGISTRATION_VCT,
      iss: issuerDid,
      legal_name: 'Seller One Realty Ltd',
      cnf: { kid: holderKid },
    })
    expect(result.keyBinding).toMatchObject({ aud: AUDIENCE, nonce: NONCE })
  })

  it('refuses a credential presented without a key-binding JWT', async () => {
    const result = await verifierDependencies(agent).verifyPresentation(issued)
    expect(result).toMatchObject({ valid: false, error: 'the presentation has no key-binding JWT' })
  })

  it('refuses a key-binding JWT whose aud or nonce was changed after signing', async () => {
    const presentation = await present()
    for (const [member, value] of [
      ['aud', 'urn:air:evil.example:agent'],
      ['nonce', `sha256:${'cd'.repeat(32)}`],
    ]) {
      const result = await verifierDependencies(agent).verifyPresentation(
        withKeyBindingMember(presentation, member, value)
      )
      expect(result.valid).toBe(false)
    }
  })

  it('refuses an empty nonce, with which Credo would not check the key-binding signature at all', async () => {
    const tampered = withKeyBindingMember(await present(), 'nonce', '')
    const result = await verifierDependencies(agent).verifyPresentation(tampered)
    expect(result).toMatchObject({ valid: false, error: 'the key-binding JWT has no aud or no nonce' })
  })

  it('refuses a credential whose issuer-signed part was changed', async () => {
    const presentation = await present()
    const [issuerJwt, ...rest] = presentation.split('~')
    const [header, payload, signature] = issuerJwt.split('.')
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString())
    const forged = Buffer.from(JSON.stringify({ ...claims, legal_name: 'Someone Else Ltd' })).toString('base64url')
    const result = await verifierDependencies(agent).verifyPresentation(
      [`${header}.${forged}.${signature}`, ...rest].join('~')
    )
    expect(result.valid).toBe(false)
  })
})

describe('resolveDid', () => {
  it('returns DID Core JSON that the engine’s key selection reads', async () => {
    const { did, kid } = await createDidKey()
    const resolved = await verifierDependencies(agent).resolveDid(did)
    expect(resolved.deactivated).toBe(false)
    expect(resolved.didDocument.id).toBe(did)
    expect(assertionKey(resolved.didDocument, did, kid)).toHaveLength(32)
  })

  it('rejects a DID it cannot resolve', async () => {
    await expect(verifierDependencies(agent).resolveDid('did:indybesu:testnet:0x0000')).rejects.toThrow()
  })

  it('resolves past Credo’s DID cache, so a changed or deactivated DID counts at once', async () => {
    const { did } = await createDidKey()
    const resolve = vi.spyOn(agent.dids, 'resolve')
    try {
      await verifierDependencies(agent).resolveDid(did)
      expect(resolve).toHaveBeenCalledWith(did, { useCache: false })
    } finally {
      resolve.mockRestore()
    }
  })
})

describe('publisherSigner', () => {
  it('signs a trust manifest with a KMS key so that the profile verifies it', async () => {
    const { keyId, publicJwk } = await agent.kms.createKey({ type: { kty: 'OKP', crv: 'Ed25519' } })
    const jwk = Kms.PublicJwk.fromPublicJwk(publicJwk)
    if (!jwk.is(Kms.Ed25519PublicJwk)) throw new Error('not an Ed25519 key')
    const did = 'did:hedera:testnet:z6MkKmsTest_0.0.4242'
    const kid = `${did}#publisher-key`
    const didDocument: DidDocumentJson = {
      id: did,
      verificationMethod: [
        { id: kid, type: 'JsonWebKey2020', controller: did, publicKeyJwk: jwk.toJson() as Record<string, unknown> },
      ],
      assertionMethod: [kid],
    }

    const manifest = await signTrustManifest(
      { contributor: did, subject: { identifier: AUDIENCE, type: 'application/a2a-agent-card+json', digest: NONCE } },
      { kid, issuedAt: new Date(), sign: publisherSigner(agent as unknown as PublisherAgent, keyId) }
    )
    expect(manifest.signature?.profile).toBe(PUBLISHER_PROFILE)
    expect(() => verifyManifestSignature(manifest, { didDocument, now: new Date(), skewSeconds: 60 })).not.toThrow()
  })
})
