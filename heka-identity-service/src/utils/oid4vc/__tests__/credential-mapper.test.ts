import { webcrypto } from 'node:crypto'

import { AgentContext, ClaimFormat, SdJwtVcPayload, X509Certificate } from '@credo-ts/core'
import { OpenId4VciCredentialFormatProfile, OpenId4VciCredentialRequestToCredentialMapper } from '@credo-ts/openid4vc'
import { createMock } from '@golevelup/ts-vitest'
import * as x509 from '@peculiar/x509'

import { createCredentialRequestToCredentialMapper, CredentialIssuanceMetadata } from '../credential-mapper'

const crypto = webcrypto as unknown as Crypto
x509.cryptoProvider.set(crypto)
const alg = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' } as const

async function makeCertificateBase64(commonName: string): Promise<string> {
  const keys = await crypto.subtle.generateKey(alg, true, ['sign', 'verify'])
  const certificate = await x509.X509CertificateGenerator.createSelfSigned(
    { keys, name: `CN=${commonName}`, notBefore: new Date('2026-01-01Z'), notAfter: new Date('2031-01-01Z') },
    crypto,
  )
  return Buffer.from(certificate.rawData).toString('base64')
}

type MapperOptions = Parameters<OpenId4VciCredentialRequestToCredentialMapper>[0]

const ONE_YEAR_MS = 365 * 24 * 60 * 60 * 1000
const ONE_DAY_MS = 24 * 60 * 60 * 1000

describe('createCredentialRequestToCredentialMapper', () => {
  let agentContext: AgentContext
  let mdocIssuerCertificate: X509Certificate
  const getMdocIssuerCertificate = vi.fn()
  const getSdJwtVcIssuerCertificate = vi.fn()
  const createMapper = () =>
    createCredentialRequestToCredentialMapper({ getMdocIssuerCertificate, getSdJwtVcIssuerCertificate })

  beforeAll(async () => {
    // Stands in for the tenant's document signer certificate, with its KMS key bound
    mdocIssuerCertificate = X509Certificate.fromEncodedCertificate(await makeCertificateBase64('Tenant DSC'))
    mdocIssuerCertificate.keyId = 'tenant-dsc-key'
  })

  beforeEach(() => {
    agentContext = createMock<AgentContext>()
    vi.mocked(agentContext.resolve).mockImplementation(((token: unknown) => {
      throw new Error(`Unexpected dependency resolved: ${String(token)}`)
    }) as AgentContext['resolve'])
    getMdocIssuerCertificate.mockReset().mockResolvedValue(mdocIssuerCertificate)
    getSdJwtVcIssuerCertificate.mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  function mapperOptions(
    credential: CredentialIssuanceMetadata,
    holderBindingKeys: unknown[],
    credentialConfigurationId = credential.credentialSupportedId,
  ): MapperOptions {
    return {
      agentContext,
      issuanceSession: { issuanceMetadata: { credentials: [credential] } },
      holderBinding: { keys: holderBindingKeys },
      credentialConfigurationId,
    } as unknown as MapperOptions
  }

  describe('mso_mdoc', () => {
    const holderJwk = { kty: 'EC', crv: 'P-256', x: 'holder-x', y: 'holder-y' }
    const mdocMetadata = (overrides: Partial<CredentialIssuanceMetadata> = {}): CredentialIssuanceMetadata => ({
      format: OpenId4VciCredentialFormatProfile.MsoMdoc,
      type: 'org.iso.18013.5.1.mDL',
      credentialSupportedId: 'mdl-config',
      issuer: {},
      namespaces: {
        'org.iso.18013.5.1': { given_name: 'John', age_over_18: 'true', age_over_65: 'false' },
      },
      ...overrides,
    })

    test("builds an mso_mdoc credential signed with the tenant's issuer certificate", async () => {
      const mapper = createMapper()
      const before = Date.now()

      const result = await mapper(mapperOptions(mdocMetadata(), [{ method: 'jwk', jwk: holderJwk }]))

      expect(result.type).toBe('credentials')
      if (result.type !== 'credentials' || result.format !== ClaimFormat.MsoMdoc) {
        throw new Error(`Unexpected result format: ${JSON.stringify(result)}`)
      }
      expect(result.credentials).toHaveLength(1)
      const [credential] = result.credentials

      expect(credential.docType).toBe('org.iso.18013.5.1.mDL')
      expect(credential.namespaces).toEqual({
        'org.iso.18013.5.1': { given_name: 'John', age_over_18: true, age_over_65: false },
      })
      expect(credential.holderKey).toBe(holderJwk)

      // Credo 0.7.1+ rejects validFrom < signed, so the mapper must leave validFrom/signed to their defaults
      expect(credential.validityInfo).toBeDefined()
      expect(credential.validityInfo).not.toHaveProperty('validFrom')
      expect(credential.validityInfo).not.toHaveProperty('signed')
      const validUntil = credential.validityInfo?.validUntil as Date
      expect(validUntil).toBeInstanceOf(Date)
      expect(validUntil.getTime() - before).toBeGreaterThan(ONE_YEAR_MS - 2 * ONE_DAY_MS)
      expect(validUntil.getTime() - before).toBeLessThan(ONE_YEAR_MS + 2 * ONE_DAY_MS)

      expect(credential.issuerCertificate).toBe(mdocIssuerCertificate)
      expect(getMdocIssuerCertificate).toHaveBeenCalledWith(agentContext)
    })

    test('fails when the tenant has no mdoc issuer certificate', async () => {
      getMdocIssuerCertificate.mockRejectedValue(new Error('No mdoc issuer is provisioned for this wallet'))
      const mapper = createMapper()

      await expect(mapper(mapperOptions(mdocMetadata(), [{ method: 'jwk', jwk: holderJwk }]))).rejects.toThrow(
        'No mdoc issuer is provisioned for this wallet',
      )
    })

    test('fails when namespaces are missing', async () => {
      const mapper = createMapper()

      await expect(
        mapper(mapperOptions(mdocMetadata({ namespaces: undefined }), [{ method: 'jwk', jwk: holderJwk }])),
      ).rejects.toThrow("'namespaces' is missing")
    })

    test('fails when the holder binding has no key', async () => {
      const mapper = createMapper()

      await expect(mapper(mapperOptions(mdocMetadata(), []))).rejects.toThrow('No holder key found for mdoc binding')
    })
  })

  describe('vc+sd-jwt', () => {
    const issuerDidUrl = 'did:key:z6MkIssuer#z6MkIssuer'
    const sdJwtMetadata = (overrides: Partial<CredentialIssuanceMetadata> = {}): CredentialIssuanceMetadata => ({
      format: OpenId4VciCredentialFormatProfile.SdJwtVc,
      type: ['https://example.com/IdentityCredential', 'IgnoredSecondType'],
      credentialSupportedId: 'sd-jwt-config',
      issuer: { did: 'did:key:z6MkIssuer', didUrl: issuerDidUrl },
      // Templates store the claims without vct; the mapper adds it from the credential type
      payload: { given_name: 'Jane', family_name: 'Doe' } as unknown as SdJwtVcPayload,
      disclosureFrame: { _sd: ['family_name'] },
      ...overrides,
    })

    test('builds one SD-JWT VC per holder binding, issued by the template DID', async () => {
      const mapper = createMapper()
      const holderBindings = [
        { method: 'did', didUrl: 'did:key:z6MkHolder1#z6MkHolder1' },
        { method: 'did', didUrl: 'did:key:z6MkHolder2#z6MkHolder2' },
      ]

      const result = await mapper(mapperOptions(sdJwtMetadata(), holderBindings))

      expect(result).toEqual({
        type: 'credentials',
        format: ClaimFormat.SdJwtDc,
        credentials: holderBindings.map((holder) => ({
          holder,
          issuer: { method: 'did', didUrl: issuerDidUrl },
          payload: { vct: 'https://example.com/IdentityCredential', given_name: 'Jane', family_name: 'Doe' },
          disclosureFrame: { _sd: ['family_name'] },
          hashingAlgorithm: 'sha-256',
        })),
      })
      // DID-signed SD-JWT issuance touches neither issuer certificate
      expect(getMdocIssuerCertificate).not.toHaveBeenCalled()
      expect(getSdJwtVcIssuerCertificate).not.toHaveBeenCalled()
    })

    test('uses a string type as vct', async () => {
      const mapper = createMapper()

      const result = await mapper(
        mapperOptions(sdJwtMetadata({ type: 'urn:example:vct' }), [{ method: 'did', didUrl: 'did:key:z6MkH#z6MkH' }]),
      )

      expect(result).toMatchObject({ credentials: [{ payload: { vct: 'urn:example:vct' } }] })
    })

    test('fails when the payload is missing', async () => {
      const mapper = createMapper()

      await expect(
        mapper(
          mapperOptions(sdJwtMetadata({ payload: undefined }), [{ method: 'did', didUrl: 'did:key:z6MkH#z6MkH' }]),
        ),
      ).rejects.toThrow("'payload' is missing")
    })

    test('fails when the issuer didUrl is missing', async () => {
      const mapper = createMapper()

      await expect(
        mapper(
          mapperOptions(sdJwtMetadata({ issuer: { did: 'did:key:z6MkIssuer' } }), [
            { method: 'did', didUrl: 'did:key:z6MkH#z6MkH' },
          ]),
        ),
      ).rejects.toThrow("'didUrl' is missing")
    })
  })

  test('fails when the requested credential configuration is not in the issuance session', async () => {
    const mapper = createMapper()

    await expect(
      mapper(
        mapperOptions(
          {
            format: OpenId4VciCredentialFormatProfile.SdJwtVc,
            type: 'urn:example:vct',
            credentialSupportedId: 'known',
            issuer: {},
          },
          [],
          'unknown',
        ),
      ),
    ).rejects.toThrow('Credential not found for id: unknown')
  })
})

type SdJwtResult = {
  credentials: Array<{
    issuer: { method: string; x5c?: X509Certificate[]; issuer?: string; didUrl?: string }
    payload: { exp?: number; status?: { status_list: { idx: number; uri: string } } }
  }>
}

const ISSUER_URL = 'https://heka.example/oid4vci/issuer-1'
// `notAfter` of the test certificates, in seconds
const LEAF_NOT_AFTER = Date.parse('2031-01-01Z') / 1000

describe('credential mapper — SD-JWT VC issuance', () => {
  let pinnedLeaf: string
  let currentLeaf: string
  const getPublicKey = vi.fn()
  const getSdJwtVcIssuerCertificate = vi.fn()
  const agentContext = { resolve: vi.fn(() => ({ getPublicKey })) } as unknown as AgentContext
  const mapper = createCredentialRequestToCredentialMapper({
    getMdocIssuerCertificate: vi.fn(),
    getSdJwtVcIssuerCertificate,
  })

  beforeAll(async () => {
    ;[pinnedLeaf, currentLeaf] = await Promise.all([
      makeCertificateBase64('heka.example (pinned)'),
      makeCertificateBase64('heka.example (current)'),
    ])
  })

  beforeEach(() => {
    getPublicKey.mockReset().mockResolvedValue({ kty: 'EC', crv: 'P-256' })
    // "The" current chain: what a tenant would sign with today (a renewal since the offer).
    const current = X509Certificate.fromEncodedCertificate(currentLeaf)
    current.keyId = 'current-key'
    getSdJwtVcIssuerCertificate.mockReset().mockResolvedValue({ certificateChain: [current], issuerUrl: ISSUER_URL })
  })

  const metadata = (overrides: Partial<CredentialIssuanceMetadata> = {}): CredentialIssuanceMetadata => ({
    format: OpenId4VciCredentialFormatProfile.SdJwtVc,
    type: 'https://example.com/vct',
    credentialSupportedId: 'cred-sd-1',
    issuer: {},
    payload: { vct: 'https://example.com/vct', given_name: 'Ada' },
    ...overrides,
  })

  const map = (credential: CredentialIssuanceMetadata, holderKeys = 1): Promise<SdJwtResult> =>
    mapper({
      agentContext,
      issuanceSession: {
        issuanceMetadata: { credentials: [credential] },
        credentialOfferPayload: { credential_issuer: ISSUER_URL },
      },
      holderBinding: {
        keys: Array.from({ length: holderKeys }, (_, index) => ({ method: 'jwk', jwk: { kid: `holder-${index}` } })),
      },
      credentialConfigurationId: 'cred-sd-1',
    } as never) as unknown as Promise<SdJwtResult>

  const statusList = {
    type: 'token-status-list' as const,
    location: 'https://heka.example/token-status-lists/tsl-1',
    index: 10,
  }

  test('signs with the chain pinned at offer time, key id bound, even after the issuer certificate rotated', async () => {
    const result = await map(
      metadata({
        issuerMode: 'x5c',
        issuerSigner: { keyId: 'pinned-key', x5c: [pinnedLeaf], issuer: ISSUER_URL },
        credentialStatus: statusList,
      }),
    )

    const { issuer } = result.credentials[0]
    expect(issuer.method).toBe('x5c')
    expect(issuer.issuer).toBe(ISSUER_URL)
    expect(issuer.x5c?.map((certificate) => certificate.toString('base64'))).toEqual([pinnedLeaf])
    expect(issuer.x5c?.[0].keyId).toBe('pinned-key')
    expect(getPublicKey).toHaveBeenCalledWith({ keyId: 'pinned-key' })
    expect(getSdJwtVcIssuerCertificate).not.toHaveBeenCalled()
  })

  test('a pinned key that no longer exists fails the request instead of signing with another identity', async () => {
    getPublicKey.mockResolvedValue(null)
    await expect(
      map(
        metadata({
          issuerMode: 'x5c',
          issuerSigner: { keyId: 'gone-key', x5c: [pinnedLeaf], issuer: ISSUER_URL },
        }),
      ),
    ).rejects.toThrow(/pinned at offer time \(gone-key\) no longer exists/)
    expect(getSdJwtVcIssuerCertificate).not.toHaveBeenCalled()
  })

  test('x5c sessions without a pin use the current chain of the issuer that made the offer', async () => {
    const result = await map(metadata({ issuerMode: 'x5c' }))

    expect(getSdJwtVcIssuerCertificate).toHaveBeenCalledWith(agentContext, ISSUER_URL)
    const { issuer } = result.credentials[0]
    expect(issuer.issuer).toBe(ISSUER_URL)
    expect(issuer.x5c?.map((certificate) => certificate.toString('base64'))).toEqual([currentLeaf])
    expect(issuer.x5c?.[0].keyId).toBe('current-key')
  })

  describe('`exp` of an x5c credential never outlives the issuer certificate', () => {
    const x5c = (payload: Record<string, unknown> = {}, pinned = true) =>
      metadata({
        issuerMode: 'x5c',
        ...(pinned ? { issuerSigner: { keyId: 'pinned-key', x5c: [pinnedLeaf], issuer: ISSUER_URL } } : {}),
        payload: { vct: 'https://example.com/vct', given_name: 'Ada', ...payload },
      })

    test.each([
      ['signed with the pinned chain', true],
      ['signed with the current chain', false],
    ])('a credential without `exp`, %s, expires with the leaf', async (_label, pinned) => {
      const result = await map(x5c({}, pinned), 2)

      expect(result.credentials.map((credential) => credential.payload.exp)).toEqual([LEAF_NOT_AFTER, LEAF_NOT_AFTER])
    })

    test('a later `exp` from the offer is cut back to the leaf expiry', async () => {
      const result = await map(x5c({ exp: LEAF_NOT_AFTER + 1 }))

      expect(result.credentials[0].payload.exp).toBe(LEAF_NOT_AFTER)
    })

    test('an earlier `exp` from the offer is kept', async () => {
      const result = await map(x5c({ exp: LEAF_NOT_AFTER - 1 }))

      expect(result.credentials[0].payload.exp).toBe(LEAF_NOT_AFTER - 1)
    })

    test('a DID-signed credential gets no `exp` of its own, and keeps the one from the offer', async () => {
      const did = { issuer: { didUrl: 'did:key:z6MkIssuer#key-1' } }
      const without = await map(metadata(did))
      const withExp = await map(
        metadata({ ...did, payload: { vct: 'https://example.com/vct', exp: LEAF_NOT_AFTER + 1 } }),
      )

      expect(without.credentials[0].payload).not.toHaveProperty('exp')
      expect(withExp.credentials[0].payload.exp).toBe(LEAF_NOT_AFTER + 1)
    })
  })

  test('every credential of a batch carries its own status-list entry', async () => {
    const result = await map(
      metadata({
        issuer: { didUrl: 'did:key:z6MkIssuer#key-1' },
        credentialStatus: { ...statusList, indexes: [10, 11, 12] },
      }),
      3,
    )
    expect(result.credentials).toHaveLength(3)
    expect(result.credentials.map((credential) => credential.payload.status?.status_list.idx)).toEqual([10, 11, 12])
    expect(new Set(result.credentials.map((credential) => credential.payload.status?.status_list.uri))).toEqual(
      new Set([statusList.location]),
    )
  })

  test('a batch larger than the entries reserved at offer time fails closed', async () => {
    await expect(
      map(
        metadata({
          issuer: { didUrl: 'did:key:z6MkIssuer#key-1' },
          credentialStatus: { ...statusList, indexes: [10, 11] },
        }),
        3,
      ),
    ).rejects.toThrow(/requested credential 3 but only 2 status-list entries were reserved/)
  })

  test('pre-batch sessions with a single index still work for one credential', async () => {
    const result = await map(metadata({ issuer: { didUrl: 'did:key:z6MkIssuer#key-1' }, credentialStatus: statusList }))
    expect(result.credentials[0].payload.status).toEqual({
      status_list: { idx: 10, uri: statusList.location },
    })
    expect(result.credentials[0].issuer).toEqual({ method: 'did', didUrl: 'did:key:z6MkIssuer#key-1' })
  })
})
