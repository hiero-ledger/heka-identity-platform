import { describe, expect, it } from 'vitest'

import { verifyDomainLinkage } from '../domain-linkage'
import { canonicalize } from '../jcs'
import { parseCompactJws } from '../jws'
import { PUBLISHER_PROFILE, TRUST_MANIFEST_JWS_TYP } from '../profiles'
import { extensionBinding, manifestSigningPayload, verifyManifestSignature } from '../trust-manifest'
import { DID, KID, NOW, ORIGIN, didDocument, domainLinkage, unsignedManifest, world } from './helpers'

describe('the signed payload', () => {
  it('leaves out only the manifest’s own signature.jws and additionalSignatures', () => {
    const manifest = {
      contributor: DID,
      extensions: { 'com.example.x': { jws: 'kept', additionalSignatures: 'kept' } },
      signature: {
        signer: DID,
        profile: PUBLISHER_PROFILE,
        issuedAt: '2026-12-20T10:00:00Z',
        jws: 'dropped',
        extra: 'kept',
      },
      additionalSignatures: ['dropped'],
    }
    expect(manifestSigningPayload(manifest)).toEqual({
      contributor: DID,
      extensions: { 'com.example.x': { jws: 'kept', additionalSignatures: 'kept' } },
      signature: { signer: DID, profile: PUBLISHER_PROFILE, issuedAt: '2026-12-20T10:00:00Z', extra: 'kept' },
    })
    // The input is not changed.
    expect(manifest.signature.jws).toBe('dropped')
  })
})

describe('signTrustManifest', () => {
  it('produces the profile’s Signature object: a detached EdDSA JWS with typ and kid', async () => {
    const w = await world()
    const signature = w.manifest.signature!
    expect(signature).toMatchObject({ signer: DID, profile: PUBLISHER_PROFILE })
    const jws = parseCompactJws(signature.jws, { detached: true })
    expect(jws.header).toEqual({ alg: 'EdDSA', typ: TRUST_MANIFEST_JWS_TYP, kid: KID })
    expect(jws.signature).toHaveLength(64)
    expect(verifyManifestSignature(w.manifest, { didDocument: w.didDocument, now: NOW, skewSeconds: 60 })).toEqual({
      kid: KID,
      issuedAt: signature.issuedAt,
    })
  })

  it('signs exactly what JSON publishes, so a published manifest verifies after a round trip', async () => {
    const w = await world()
    const published = JSON.parse(JSON.stringify(w.manifest))
    expect(canonicalize(manifestSigningPayload(published))).toBe(
      canonicalize(manifestSigningPayload(w.manifest as never))
    )
    expect(() =>
      verifyManifestSignature(published, { didDocument: w.didDocument, now: NOW, skewSeconds: 60 })
    ).not.toThrow()
  })

  it.each([
    ['b64', { b64: false }],
    ['jwk', { jwk: { kty: 'OKP' } }],
    ['crit', { crit: ['exp'] }],
    ['a member the profile does not define', { cty: 'json' }],
  ])('refuses a protected header with %s', async (_case, extra) => {
    const w = await world()
    const [header, , signature] = w.manifest.signature!.jws.split('.')
    const changed = Buffer.from(
      JSON.stringify({ ...JSON.parse(Buffer.from(header, 'base64url').toString()), ...extra })
    ).toString('base64url')
    const manifest = { ...w.manifest, signature: { ...w.manifest.signature!, jws: `${changed}..${signature}` } }
    expect(() => verifyManifestSignature(manifest, { didDocument: w.didDocument, now: NOW, skewSeconds: 60 })).toThrow(
      /must not contain|does not define/
    )
  })

  it('refuses a JWS that carries its payload, or alg none', async () => {
    const w = await world()
    const [header, , signature] = w.manifest.signature!.jws.split('.')
    const attached = { ...w.manifest, signature: { ...w.manifest.signature!, jws: `${header}.e30.${signature}` } }
    expect(() => verifyManifestSignature(attached, { didDocument: w.didDocument, now: NOW, skewSeconds: 60 })).toThrow(
      'empty payload'
    )
    const none = Buffer.from(JSON.stringify({ alg: 'none', typ: TRUST_MANIFEST_JWS_TYP, kid: KID })).toString(
      'base64url'
    )
    const unsigned = { ...w.manifest, signature: { ...w.manifest.signature!, jws: `${none}..` } }
    expect(() => verifyManifestSignature(unsigned, { didDocument: w.didDocument, now: NOW, skewSeconds: 60 })).toThrow(
      'is not EdDSA'
    )
  })

  it('allows the configured clock skew around issuedAt', async () => {
    const w = await world()
    const issuedAt = new Date(w.manifest.signature!.issuedAt)
    const justBefore = new Date(issuedAt.getTime() - 30_000)
    expect(() =>
      verifyManifestSignature(w.manifest, { didDocument: w.didDocument, now: justBefore, skewSeconds: 60 })
    ).not.toThrow()
    expect(() =>
      verifyManifestSignature(w.manifest, { didDocument: w.didDocument, now: justBefore, skewSeconds: 0 })
    ).toThrow('not valid yet')
  })
})

describe('extensionBinding', () => {
  it('distinguishes verified, mismatch, unverifiable and not selected', async () => {
    const w = await world()
    const key = Object.keys(w.entry.extensions!)[0]
    const manifest = w.manifest
    expect(extensionBinding(w.entry, manifest, key)).toBe('verified')
    expect(extensionBinding({ ...w.entry, extensions: { [key]: { url: 'https://x.example' } } }, manifest, key)).toBe(
      'mismatch'
    )
    expect(extensionBinding({ ...w.entry, extensions: {} }, manifest, key)).toBe('unverifiable')
    expect(extensionBinding({ ...w.entry, extensions: { [key]: { n: NaN } } }, manifest, key)).toBe('unverifiable')
    expect(extensionBinding(w.entry, manifest, 'com.example.other')).toBe('not-selected')
    const unselected = { ...manifest, subject: { ...unsignedManifest(w).subject!, extensionDigests: undefined } }
    expect(extensionBinding(w.entry, unselected, key)).toBe('not-selected')
  })

  it('treats a JSON null extension as a value, not as a missing member', async () => {
    const w = await world()
    const key = 'com.example.nothing'
    const subject = { ...w.manifest.subject!, extensionDigests: { [key]: `sha256:${'0'.repeat(64)}` } }
    expect(extensionBinding({ ...w.entry, extensions: { [key]: null } }, { ...w.manifest, subject }, key)).toBe(
      'mismatch'
    )
  })
})

describe('the Domain Linkage Credential', () => {
  it('holds exactly what DIF specifies, and verifies for its DID and origin', async () => {
    const w = await world()
    const jwt = await domainLinkage(w.key)
    const parsed = parseCompactJws(jwt, { detached: false })
    expect(parsed.header).toEqual({ alg: 'EdDSA', kid: KID })
    const payload = JSON.parse(Buffer.from(parsed.encodedPayload, 'base64url').toString())
    expect(Object.keys(payload).sort()).toEqual(['exp', 'iss', 'nbf', 'sub', 'vc'])
    expect(payload.vc).toMatchObject({
      type: ['VerifiableCredential', 'DomainLinkageCredential'],
      issuer: DID,
      credentialSubject: { id: DID, origin: ORIGIN },
    })
    expect(payload.vc.id).toBeUndefined()

    const configuration = {
      '@context': 'https://identity.foundation/.well-known/did-configuration/v1',
      linked_dids: [jwt],
    }
    const check = { did: DID, origin: ORIGIN, didDocument: didDocument(w.key), now: NOW, skewSeconds: 60 }
    expect(verifyDomainLinkage(configuration, check)).toEqual({ linked: true })
    expect(verifyDomainLinkage({ linked_dids: [jwt] }, check)).toMatchObject({ linked: false })
  })
})
