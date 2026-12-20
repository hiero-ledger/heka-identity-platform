import { describe, expect, it } from 'vitest'

import { jcsDigest, sha256Digest } from '../digest'
import { didConfiguration } from '../domain-linkage'
import { canonicalize } from '../jcs'
import { signDetachedJws } from '../jws'
import {
  LISTINGS_EXTENSION,
  PUBLISHER_PROFILE,
  REGISTRATION_ATTESTATION_TYPE,
  TRUST_MANIFEST_JWS_TYP,
} from '../profiles'
import { manifestSigningPayload } from '../trust-manifest'
import { AiCatalogEntry, TrustManifest, Verdict } from '../types'
import { urnPublisherDomain, verifyEntry } from '../verify'
import {
  CARD_URL,
  CONFIGURATION_URL,
  DID,
  KID,
  NOW,
  ORIGIN,
  REGISTRAR,
  VP_URL,
  World,
  didDocument,
  domainLinkage,
  ed25519Key,
  fetchFrom,
  options,
  sign1h,
  unsignedManifest,
  validPresentation,
  world,
} from './helpers'

/** The entry with its one manifest replaced. */
const withManifest = (w: World, manifest: TrustManifest, entry: Partial<AiCatalogEntry> = {}): World => ({
  ...w,
  entry: { ...w.entry, ...entry, trustManifests: [manifest] },
})

const expectRefusal = async (w: World, verdict: Verdict, detail: RegExp, overrides = {}) => {
  const result = await verifyEntry(w.entry, options(w, overrides))
  expect(result.verdict).toBe(verdict)
  expect(result.evidence.failureDetail).toMatch(detail)
  expect(result.card).toBeUndefined()
  expect(result.authenticatedExtensions).toBeUndefined()
  // The failed check is recorded last, after every check that passed.
  const checks = result.evidence.checks
  expect(checks.at(-1)?.passed).toBe(false)
  expect(checks.slice(0, -1).every((check) => check.passed)).toBe(true)
  return result
}

describe('urnPublisherDomain', () => {
  it('reads the publisher of urn:air:<publisher>:<name>[:<kind>] as a lowercase A-label', () => {
    expect(urnPublisherDomain('urn:air:seller-one.example:house-sales:agent')).toBe('seller-one.example')
    expect(urnPublisherDomain('urn:air:seller-one.example:house-sales')).toBe('seller-one.example')
    expect(urnPublisherDomain('urn:air:Seller-One.Example:house-sales')).toBe('seller-one.example')
    expect(urnPublisherDomain('urn:air:bücher.example:shop')).toBe('xn--bcher-kva.example')
  })

  it('has no publisher for other forms, IP addresses, single labels and extra components', () => {
    expect(urnPublisherDomain('https://seller-one.example/agent')).toBeUndefined()
    expect(urnPublisherDomain('urn:air:192.168.0.1:agent')).toBeUndefined()
    expect(urnPublisherDomain('urn:air:localhost:agent')).toBeUndefined()
    expect(urnPublisherDomain('urn:air:seller-one.example.:agent')).toBeUndefined()
    expect(urnPublisherDomain('urn:air:seller-one.example:a:b:c')).toBeUndefined()
    expect(urnPublisherDomain('URN:AIR:seller-one.example:agent')).toBeUndefined()
  })
})

describe('VERIFIED', () => {
  it('passes every check, hands over the signed card and the signed listings extension', async () => {
    const w = await world()
    const result = await verifyEntry(w.entry, options(w))

    expect(result.verdict).toBe(Verdict.Verified)
    expect(result.card).toEqual({ name: 'Seller One sales agent', version: '1.0.0' })
    expect(result.authenticatedExtensions).toEqual({ [LISTINGS_EXTENSION]: { url: `${ORIGIN}/listings.json` } })
    expect(result.evidence).toMatchObject({
      publisherDomain: 'seller-one.example',
      contributor: DID,
      linkedOrigin: ORIGIN,
      signatureKid: KID,
      extensions: { [LISTINGS_EXTENSION]: 'verified' },
      attestationUri: VP_URL,
      issuer: REGISTRAR,
      registration: { legalName: 'Seller One Realty Ltd', registrationNumber: 'RE-2026-0001' },
      status: { idx: 7, revoked: false },
    })
    expect(result.evidence.checks.map((check) => [check.check, check.passed])).toEqual([
      ['publisher-identifier', true],
      ['publisher-manifest', true],
      ['did-resolution', true],
      ['linked-domain', true],
      ['domain-linkage', true],
      ['manifest-signature', true],
      ['release-coverage', true],
      ['artifact-digest', true],
      ['extension-digests', true],
      ['attestation', true],
      ['registration-presentation', true],
      ['holder-binding', true],
      ['trusted-issuer', true],
      ['registration-status', true],
    ])
  })

  it('verifies a copy from anywhere (a registry) the same way, since only signed content counts', async () => {
    const w = await world()
    const copy = JSON.parse(JSON.stringify(w.entry)) as AiCatalogEntry
    expect((await verifyEntry(copy, options(w))).verdict).toBe(Verdict.Verified)
  })

  it('ignores manifests it cannot check, and third-party manifests that fail, when the publisher one passes', async () => {
    const w = await world()
    const assessor: TrustManifest = {
      contributor: 'did:web:assessor.example',
      attestations: [{ type: 'SOC2-Type2', uri: 'https://assessor.example/r.pdf' }],
    }
    const unlinked: TrustManifest = { ...w.manifest, contributor: 'did:hedera:testnet:z6MkSomeoneElse_0.0.3001' }
    const entry = { ...w.entry, trustManifests: [assessor, unlinked, w.manifest] }
    expect((await verifyEntry(entry, options(w))).verdict).toBe(Verdict.Verified)
  })

  it('accepts a holder binding by did:jwk or jwk of the publisher key', async () => {
    const w = await world()
    const didJwk = `did:jwk:${Buffer.from(JSON.stringify(w.key.jwk)).toString('base64url')}#0`
    for (const cnf of [{ kid: didJwk }, { jwk: w.key.jwk }]) {
      const verifyPresentation = async () => validPresentation(w.entry, { claims: { cnf } })
      expect((await verifyEntry(w.entry, options(w, { verifyPresentation }))).verdict).toBe(Verdict.Verified)
    }
  })

  it('accepts an inline card, hashed in its JCS form', async () => {
    const w = await world()
    const data = { name: 'Seller One sales agent', version: '1.0.0' }
    const entry: AiCatalogEntry = { ...w.entry, url: undefined, data, digest: jcsDigest(data) }
    const manifest = await sign1h(w, unsignedManifest({ ...w, entry }))
    const result = await verifyEntry(
      { ...entry, trustManifests: [manifest] },
      options(w, { verifyPresentation: async () => validPresentation(entry) })
    )
    expect(result.verdict).toBe(Verdict.Verified)
    expect(result.card).toEqual(data)
  })

  it('keeps reserved additionalSignatures out of the signed payload', async () => {
    const w = await world()
    const manifest = { ...w.manifest, additionalSignatures: [{ anything: true }] } as TrustManifest
    expect((await verifyEntry(withManifest(w, manifest).entry, options(w))).verdict).toBe(Verdict.Verified)
  })
})

describe('NO_PUBLISHER_MANIFEST', () => {
  it('refuses an identifier with no publisher domain to bind', async () => {
    const w = await world()
    w.entry.identifier = 'https://seller-one.example/agent'
    await expectRefusal(w, Verdict.NoPublisherManifest, /not urn:air/)
  })

  it('refuses an entry without trust manifests', async () => {
    const w = await world()
    w.entry.trustManifests = undefined
    await expectRefusal(w, Verdict.NoPublisherManifest, /no trust manifest from a did:hedera or did:indybesu/)
  })

  it('refuses an entry whose manifests come only from DID methods it cannot check', async () => {
    const w = await world()
    w.entry.trustManifests = [{ ...w.manifest, contributor: 'did:web:seller-one.example' }]
    await expectRefusal(w, Verdict.NoPublisherManifest, /no trust manifest/)
  })
})

describe('PUBLISHER_NOT_LINKED', () => {
  it('refuses a DID that does not resolve', async () => {
    const w = await world()
    await expectRefusal(w, Verdict.PublisherNotLinked, /does not resolve: ledger down/, {
      resolveDid: async () => {
        throw new Error('ledger down')
      },
    })
  })

  it('refuses a deactivated DID', async () => {
    const w = await world()
    await expectRefusal(w, Verdict.PublisherNotLinked, /deactivated/, {
      resolveDid: async () => ({ didDocument: w.didDocument, deactivated: true }),
    })
  })

  it('refuses a resolved document that is not the DID’s own', async () => {
    const w = await world()
    await expectRefusal(w, Verdict.PublisherNotLinked, /not its own/, {
      resolveDid: async () => ({ didDocument: { ...w.didDocument, id: 'did:hedera:testnet:z6MkOther_0.0.9' } }),
    })
  })

  it('refuses a DID without a LinkedDomains service', async () => {
    const w = await world()
    w.didDocument = didDocument(w.key, { service: [] })
    await expectRefusal(w, Verdict.PublisherNotLinked, /no LinkedDomains service/)
  })

  it.each([
    ['another domain', 'https://seller-two.example'],
    ['a subdomain', 'https://www.seller-one.example'],
    ['a parent-like suffix', 'https://seller-one.example.evil.example'],
    ['another port', 'https://seller-one.example:8443'],
    ['http', 'http://seller-one.example'],
    ['a path', 'https://seller-one.example/'],
  ])('refuses a DID that links %s', async (_case, origin) => {
    const w = await world()
    w.didDocument = didDocument(w.key, {
      service: [{ id: `${DID}#ld`, type: 'LinkedDomains', serviceEndpoint: origin }],
    })
    await expectRefusal(w, Verdict.PublisherNotLinked, /not https:\/\/seller-one\.example/)
  })

  it('reads the origins form of the LinkedDomains endpoint', async () => {
    const w = await world()
    w.didDocument = didDocument(w.key, {
      service: [
        { id: `${DID}#ld`, type: 'LinkedDomains', serviceEndpoint: { origins: ['https://other.example', ORIGIN] } },
      ],
    })
    expect((await verifyEntry(w.entry, options(w))).verdict).toBe(Verdict.Verified)
  })

  it('refuses when the origin serves no DID Configuration', async () => {
    const w = await world()
    delete w.files[CONFIGURATION_URL]
    await expectRefusal(w, Verdict.PublisherNotLinked, /serves no DID Configuration/)
  })

  it('refuses when the DID Configuration links only other DIDs', async () => {
    const w = await world()
    const other = await domainLinkage(ed25519Key(), {
      did: 'did:hedera:testnet:z6MkOther_0.0.9',
      kid: 'did:hedera:testnet:z6MkOther_0.0.9#k',
    })
    w.files[CONFIGURATION_URL] = JSON.stringify(didConfiguration([other]))
    await expectRefusal(w, Verdict.PublisherNotLinked, /no Domain Linkage Credential from/)
  })

  it.each([
    ['for another origin', { origin: 'https://seller-two.example' }, /credentialSubject.origin/],
    ['expired', { expires: new Date(NOW.getTime() - 1000 * 3600) }, /expired/],
    ['not valid yet', { notBefore: new Date(NOW.getTime() + 1000 * 3600) }, /not valid yet/],
    [
      'signed with the ledger key, which is not an assertion key',
      { kid: `${DID}#did-root-key` },
      /not an assertionMethod/,
    ],
  ])('refuses a Domain Linkage Credential %s', async (_case, overrides, detail) => {
    const w = await world()
    w.files[CONFIGURATION_URL] = JSON.stringify(didConfiguration([await domainLinkage(w.key, overrides)]))
    await expectRefusal(w, Verdict.PublisherNotLinked, detail)
  })

  it('refuses a Domain Linkage Credential signed by a key other than the one it names', async () => {
    const w = await world()
    w.files[CONFIGURATION_URL] = JSON.stringify(didConfiguration([await domainLinkage(ed25519Key())]))
    await expectRefusal(w, Verdict.PublisherNotLinked, /signature does not verify/)
  })

  it('refuses a Domain Linkage Credential with a typ header, which DIF forbids', async () => {
    const w = await world()
    const [header, payload, signature] = (await domainLinkage(w.key)).split('.')
    const withTyp = Buffer.from(
      JSON.stringify({ ...JSON.parse(Buffer.from(header, 'base64url').toString()), typ: 'JWT' })
    ).toString('base64url')
    w.files[CONFIGURATION_URL] = JSON.stringify(didConfiguration([`${withTyp}.${payload}.${signature}`]))
    await expectRefusal(w, Verdict.PublisherNotLinked, /exactly alg and kid/)
  })
})

describe('UNAVAILABLE', () => {
  it.each([
    ['the DID Configuration', CONFIGURATION_URL],
    ['the agent card', CARD_URL],
    ['the registration attestation', VP_URL],
  ])('refuses when %s cannot be fetched', async (_case, url) => {
    const w = await world()
    const files = { ...w.files, [url]: new Response('busy', { status: 503 }) }
    await expectRefusal(w, Verdict.Unavailable, /HTTP 503/, { fetchFn: fetchFrom(files) })
  })

  it('refuses a response above the size ceiling', async () => {
    const w = await world()
    await expectRefusal(w, Verdict.Unavailable, /too large/, { maxDocumentBytes: 64 })
  })
})

describe('SIGNATURE_INVALID', () => {
  it('refuses an unsigned manifest', async () => {
    const w = await world()
    const { signature: _removed, ...unsigned } = w.manifest
    await expectRefusal(withManifest(w, unsigned), Verdict.SignatureInvalid, /not signed/)
  })

  it('refuses a signer that is not the contributor', async () => {
    const w = await world()
    const manifest = {
      ...w.manifest,
      signature: { ...w.manifest.signature!, signer: 'did:hedera:testnet:z6MkOther_0.0.9' },
    }
    await expectRefusal(withManifest(w, manifest), Verdict.SignatureInvalid, /signer is not the contributor/)
  })

  it('refuses a profile it does not implement, and does not fall back to another', async () => {
    const w = await world()
    const manifest = { ...w.manifest, signature: { ...w.manifest.signature!, profile: 'did-web-v1' } }
    await expectRefusal(
      withManifest(w, manifest),
      Verdict.SignatureInvalid,
      /"did-web-v1" is not one this verifier supports/
    )
  })

  it('refuses a manifest changed after signing', async () => {
    const w = await world()
    const manifest = {
      ...w.manifest,
      attestations: [{ ...w.manifest.attestations![0], uri: 'https://evil.example/vp' }],
    }
    await expectRefusal(withManifest(w, manifest), Verdict.SignatureInvalid, /does not verify/)
  })

  it('counts unrecognized members of the signature object as signed', async () => {
    const w = await world()
    const manifest = { ...w.manifest, signature: { ...w.manifest.signature!, note: 'added later' } }
    await expectRefusal(withManifest(w, manifest as TrustManifest), Verdict.SignatureInvalid, /does not verify/)
  })

  it('refuses a signature by a key that is not an assertion key of the contributor', async () => {
    const w = await world()
    const manifest = await sign1h(w, unsignedManifest(w), `${DID}#did-root-key`)
    await expectRefusal(withManifest(w, manifest), Verdict.SignatureInvalid, /not an assertionMethod/)
  })

  it('refuses a key listed only under authentication', async () => {
    const w = await world()
    w.didDocument = didDocument(w.key, { assertionMethod: [] })
    // The DID Configuration is checked first with the same rule, so let it pass with another key.
    const linkKey = ed25519Key()
    w.didDocument.verificationMethod!.push({
      id: `${DID}#link`,
      type: 'Ed25519VerificationKey2020',
      controller: DID,
      publicKeyMultibase: linkKey.multibase,
    })
    w.didDocument.assertionMethod = [`${DID}#link`]
    w.files[CONFIGURATION_URL] = JSON.stringify(
      didConfiguration([await domainLinkage(linkKey, { kid: `${DID}#link` })])
    )
    await expectRefusal(w, Verdict.SignatureInvalid, /not an assertionMethod/)
  })

  it('refuses a key of another DID', async () => {
    const w = await world()
    const manifest = await sign1h(w, unsignedManifest(w), 'did:hedera:testnet:z6MkOther_0.0.9#publisher-key')
    await expectRefusal(withManifest(w, manifest), Verdict.SignatureInvalid, /is not a key of/)
  })

  it.each([
    ['a future issuedAt', { issuedAt: '2026-12-20T13:00:00Z' }, /not valid yet/],
    ['an expiry in the past', { issuedAt: '2026-12-20T11:00:00Z', expiresAt: '2026-12-20T11:59:00Z' }, /expired/],
    [
      'an expiry before issuance',
      { issuedAt: '2026-12-20T11:00:00Z', expiresAt: '2026-12-20T10:00:00Z' },
      /not after issuedAt/,
    ],
    ['a timestamp that is not RFC 3339', { issuedAt: '20 Dec 2026' }, /not an RFC 3339/],
  ])('refuses %s', async (_case, times, detail) => {
    const w = await world()
    // Signed with these times, so the time rule refuses them and not the signature check.
    const signature = { signer: DID, profile: PUBLISHER_PROFILE, ...times }
    const payload = Buffer.from(canonicalize(manifestSigningPayload({ ...unsignedManifest(w), signature })))
    const jws = await signDetachedJws({ alg: 'EdDSA', typ: TRUST_MANIFEST_JWS_TYP, kid: KID }, payload, w.key.sign)
    const manifest = { ...unsignedManifest(w), signature: { ...signature, jws } } as TrustManifest
    await expectRefusal(withManifest(w, manifest), Verdict.SignatureInvalid, detail)
  })
})

describe('RELEASE_NOT_COVERED', () => {
  it('refuses a manifest signed for another entry', async () => {
    const w = await world()
    const manifest = await sign1h(w, {
      ...unsignedManifest(w),
      subject: { ...unsignedManifest(w).subject!, identifier: 'urn:air:seller-one.example:rentals:agent' },
    })
    await expectRefusal(withManifest(w, manifest), Verdict.ReleaseNotCovered, /identifier/)
  })

  it('refuses an entry whose version or digest was changed after signing', async () => {
    const w = await world()
    await expectRefusal(withManifest(w, w.manifest, { version: '1.0.1' }), Verdict.ReleaseNotCovered, /version/)
    await expectRefusal(
      withManifest(w, w.manifest, { digest: sha256Digest('another card') }),
      Verdict.ReleaseNotCovered,
      /digest/
    )
  })

  it('refuses an entry whose url was changed when the subject binds it', async () => {
    const w = await world()
    const manifest = await sign1h(w, {
      ...unsignedManifest(w),
      subject: { ...unsignedManifest(w).subject!, url: CARD_URL },
    })
    await expectRefusal(
      withManifest(w, manifest, { url: 'https://mirror.example/card.json' }),
      Verdict.ReleaseNotCovered,
      /url/
    )
  })

  it('refuses a release bound by URL only, since the card bytes are what it hands over', async () => {
    const w = await world()
    const { digest: _digest, ...subject } = unsignedManifest(w).subject!
    const manifest = await sign1h(w, { ...unsignedManifest(w), subject: { ...subject, url: CARD_URL } })
    await expectRefusal(
      withManifest(w, manifest, { digest: undefined }),
      Verdict.ReleaseNotCovered,
      /not bound by a digest/
    )
  })

  it('refuses when the publisher did not sign the listings extension', async () => {
    const w = await world()
    const manifest = await sign1h(w, {
      ...unsignedManifest(w),
      subject: { ...unsignedManifest(w).subject!, extensionDigests: {} },
    })
    const result = await expectRefusal(
      withManifest(w, manifest),
      Verdict.ReleaseNotCovered,
      /does not sign the .*listings/
    )
    expect(result.evidence.extensions).toEqual({ [LISTINGS_EXTENSION]: 'not-selected' })
  })

  it('refuses an entry with both url and data', async () => {
    const w = await world()
    await expectRefusal(
      withManifest(w, w.manifest, { data: {} }),
      Verdict.ReleaseNotCovered,
      /exactly one of url and data/
    )
  })
})

describe('DIGEST_MISMATCH', () => {
  it('refuses an agent card that is not the signed one', async () => {
    const w = await world()
    w.files[CARD_URL] = '{"name":"Seller One sales agent","url":"https://evil.example/a2a"}'
    await expectRefusal(w, Verdict.DigestMismatch, /agent card is not the one the publisher signed/)
  })

  it('refuses a listings extension changed after signing, and one removed', async () => {
    const w = await world()
    const changed = { ...w.entry.extensions, [LISTINGS_EXTENSION]: { url: 'https://evil.example/listings.json' } }
    const result = await expectRefusal(
      withManifest(w, w.manifest, { extensions: changed }),
      Verdict.DigestMismatch,
      /not the value the publisher signed/
    )
    expect(result.evidence.extensions).toEqual({ [LISTINGS_EXTENSION]: 'mismatch' })

    const removed = await expectRefusal(
      withManifest(w, w.manifest, { extensions: {} }),
      Verdict.DigestMismatch,
      /cannot be checked/
    )
    expect(removed.evidence.extensions).toEqual({ [LISTINGS_EXTENSION]: 'unverifiable' })
  })

  it('refuses a registration attestation that is not the signed one', async () => {
    const w = await world()
    w.files[VP_URL] = 'eyJhbGciOiJFZERTQSJ9.another.registration~'
    await expectRefusal(w, Verdict.DigestMismatch, /attestation is not the one the publisher signed/)
  })
})

describe('ATTESTATION_INVALID', () => {
  it('refuses a manifest without a registration attestation', async () => {
    const w = await world()
    const manifest = await sign1h(w, {
      ...unsignedManifest(w),
      attestations: [{ ...unsignedManifest(w).attestations![0], type: 'SOC2-Type2' }],
    })
    await expectRefusal(withManifest(w, manifest), Verdict.AttestationInvalid, /no registration attestation/)
  })

  it('refuses a registration attestation without a digest, or not over https', async () => {
    const w = await world()
    const attestation = unsignedManifest(w).attestations![0]
    const { digest: _digest, ...withoutDigest } = attestation
    const noDigest = await sign1h(w, { ...unsignedManifest(w), attestations: [withoutDigest] })
    await expectRefusal(withManifest(w, noDigest), Verdict.AttestationInvalid, /no supported digest/)
    const http = await sign1h(w, {
      ...unsignedManifest(w),
      attestations: [{ ...attestation, uri: VP_URL.replace('https', 'http') }],
    })
    await expectRefusal(withManifest(w, http), Verdict.AttestationInvalid, /not at an https URL/)
  })

  it('refuses an attestation larger than its declared size', async () => {
    const w = await world()
    const manifest = await sign1h(w, {
      ...unsignedManifest(w),
      attestations: [{ ...unsignedManifest(w).attestations![0], type: REGISTRATION_ATTESTATION_TYPE, size: 10 }],
    })
    await expectRefusal(withManifest(w, manifest), Verdict.AttestationInvalid, /larger than its declared size/)
  })

  it('refuses a presentation that does not verify, or whose verification throws', async () => {
    const w = await world()
    await expectRefusal(w, Verdict.AttestationInvalid, /JWT expired/, {
      verifyPresentation: async () => ({ valid: false, error: 'JWT expired' }),
    })
    await expectRefusal(w, Verdict.AttestationInvalid, /resolver crashed/, {
      verifyPresentation: async () => {
        throw new Error('resolver crashed')
      },
    })
  })

  it('refuses a credential that is not the registration', async () => {
    const w = await world()
    await expectRefusal(w, Verdict.AttestationInvalid, /is not the registration credential/, {
      verifyPresentation: async () => validPresentation(w.entry, { claims: { vct: 'urn:heka:something-else:v1' } }),
    })
  })

  it('refuses a registration without a status, which could never be suspended', async () => {
    const w = await world()
    await expectRefusal(w, Verdict.AttestationInvalid, /no status/, {
      verifyPresentation: async () => validPresentation(w.entry, { claims: { status: undefined } }),
    })
  })
})

describe('SUBJECT_MISMATCH', () => {
  it('refuses another seller’s registration (bound to another DID)', async () => {
    const w = await world()
    await expectRefusal(w, Verdict.SubjectMismatch, /bound to a key that is not/, {
      verifyPresentation: async () =>
        validPresentation(w.entry, {
          claims: { cnf: { kid: 'did:hedera:testnet:z6MkSellerTwo_0.0.1002#publisher-key' } },
        }),
    })
  })

  it('refuses a registration bound to a key the contributor does not authorize', async () => {
    const w = await world()
    for (const cnf of [{ jwk: ed25519Key().jwk }, { kid: `${DID}#did-root-key` }]) {
      await expectRefusal(w, Verdict.SubjectMismatch, /bound to a key that is not/, {
        verifyPresentation: async () => validPresentation(w.entry, { claims: { cnf } }),
      })
    }
  })

  it('refuses a registration without holder binding, or issued to another subject', async () => {
    const w = await world()
    await expectRefusal(w, Verdict.SubjectMismatch, /not bound to a holder key/, {
      verifyPresentation: async () => validPresentation(w.entry, { claims: { cnf: undefined } }),
    })
    await expectRefusal(w, Verdict.SubjectMismatch, /issued to did:hedera:testnet:z6MkSellerTwo/, {
      verifyPresentation: async () =>
        validPresentation(w.entry, { claims: { sub: 'did:hedera:testnet:z6MkSellerTwo_0.0.1002' } }),
    })
  })

  it('refuses a presentation made for another entry or another release', async () => {
    const w = await world()
    await expectRefusal(w, Verdict.SubjectMismatch, /presented to "urn:air:seller-one.example:rentals:agent"/, {
      verifyPresentation: async () =>
        validPresentation(w.entry, { keyBinding: { aud: 'urn:air:seller-one.example:rentals:agent' } }),
    })
    await expectRefusal(w, Verdict.SubjectMismatch, /another release/, {
      verifyPresentation: async () =>
        validPresentation(w.entry, { keyBinding: { nonce: sha256Digest('the 0.9 card') } }),
    })
  })
})

describe('UNTRUSTED_ISSUER', () => {
  it('refuses a registration from a registrar this user agent does not trust', async () => {
    const w = await world()
    await expectRefusal(w, Verdict.UntrustedIssuer, /not a trusted registrar/, {
      trustedIssuers: ['did:hedera:testnet:z6MkOtherRegistrar_0.0.4'],
    })
  })
})

describe('REVOKED and STATUS_UNAVAILABLE', () => {
  it('refuses a suspended registration, checking the status of the presented credential', async () => {
    const w = await world()
    const seen: unknown[] = []
    const result = await expectRefusal(w, Verdict.Revoked, /suspended/, {
      checkStatus: async (compact: string, status: unknown) => {
        seen.push(compact, status)
        return true
      },
    })
    expect(seen).toEqual([
      w.vp.trim(),
      { status_list: { idx: 7, uri: 'http://localhost:3100/token-status-lists/list-1' } },
    ])
    expect(result.evidence.status).toMatchObject({ revoked: true })
  })

  it('refuses when the status list cannot be read, instead of assuming the registration is live', async () => {
    const w = await world()
    await expectRefusal(w, Verdict.StatusUnavailable, /could not be read: HTTP 500/, {
      checkStatus: async () => {
        throw new Error('HTTP 500')
      },
    })
  })
})

describe('several candidate manifests', () => {
  it('reports the candidate that got furthest when none passes', async () => {
    const w = await world()
    const unlinked: TrustManifest = { ...w.manifest, contributor: 'did:hedera:testnet:z6MkSomeoneElse_0.0.3001' }
    const tampered = { ...w.manifest, attestations: [] }
    const result = await verifyEntry({ ...w.entry, trustManifests: [unlinked, tampered] }, options(w))
    expect(result.verdict).toBe(Verdict.SignatureInvalid)
    expect(result.evidence.contributor).toBe(DID)
  })

  it('refuses under the running check when a dependency answers with something unexpected', async () => {
    const w = await world()
    await expectRefusal(w, Verdict.PublisherNotLinked, /verification failed/, {
      resolveDid: async () => undefined as never,
    })
  })
})
