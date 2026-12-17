import { Kms, X509Certificate, X509KeyUsage } from '@credo-ts/core'
import { createMock } from '@golevelup/ts-vitest'
import { NotFoundException, UnprocessableEntityException } from '@nestjs/common'
import { createAccessCertificate } from '@owf/eudi-access-certificate'

import { Agent, TenantAgent } from 'common/agent'

import { X509SignerService } from '../x509-signer.service'

// The certificates themselves are covered with real keys in `x509-certificates.test.ts`; here the package is
// replaced, to look at what the service asks of it and at the signer records.
vi.mock('@owf/eudi-access-certificate', () => ({ createAccessCertificate: vi.fn() }))

const accessCertificate = {
  subject: {
    commonName: 'Example Verifier',
    organizationName: 'Example Operator GmbH',
    organizationIdentifier: 'NTRDE-HRB123456',
    countryName: 'DE',
  },
  cpsUri: 'https://operator.example/cps',
  contact: { uris: ['https://operator.example/support'], emails: [], phoneNumbers: [] },
}

describe('X509SignerService', () => {
  let service: X509SignerService
  let tenantAgent: TenantAgent

  const mockCreateKey = vi.fn()
  const mockCreateCertificate = vi.fn()
  const mockDidsCreate = vi.fn()
  const mockSave = vi.fn()
  const mockFindById = vi.fn()
  const mockFindAllByQuery = vi.fn()
  const mockUpdate = vi.fn()
  const mockDeleteById = vi.fn()
  const mockDeleteKey = vi.fn()
  const mockGlobalFindAllByQuery = vi.fn()
  const mockGlobalSave = vi.fn()
  const mockGlobalCreateKey = vi.fn()
  const mockGlobalCreateCertificate = vi.fn()
  const mockGlobalSign = vi.fn()

  let globalAgent: Agent

  const buildCert = () => ({
    keyId: undefined as string | undefined,
    publicJwk: { marker: 'cert-public-jwk' },
    data: { notBefore: new Date('2026-01-01T00:00:00Z'), notAfter: new Date('2036-01-01T00:00:00Z') },
    getThumbprintInHex: vi.fn().mockResolvedValue('abcd1234'),
    toString: vi.fn().mockReturnValue('BASE64_CERT'),
  })

  beforeEach(() => {
    vi.clearAllMocks()

    globalAgent = createMock<Agent>({
      genericRecords: { findAllByQuery: mockGlobalFindAllByQuery, save: mockGlobalSave },
      kms: { createKey: mockGlobalCreateKey, sign: mockGlobalSign },
      x509: { createCertificate: mockGlobalCreateCertificate },
      context: {},
      agencyConfig: {
        accessCertificate,
        oidConfig: { verificationEndpoint: 'https://verifier.example.com:8443/oid4vp' },
      },
    })
    service = new X509SignerService(globalAgent)

    tenantAgent = createMock<TenantAgent>({
      kms: { createKey: mockCreateKey, deleteKey: mockDeleteKey },
      x509: { createCertificate: mockCreateCertificate },
      dids: { create: mockDidsCreate },
      genericRecords: {
        save: mockSave,
        findById: mockFindById,
        findAllByQuery: mockFindAllByQuery,
        update: mockUpdate,
        deleteById: mockDeleteById,
      },
      context: {},
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe('provision', () => {
    const tenantPublicJwk = { kty: 'EC', crv: 'P-256', kid: 'kms-1' }
    let leaf: ReturnType<typeof buildCert>

    /** The options of the only `createAccessCertificate` call. */
    const accessCertificateOptions = () => vi.mocked(createAccessCertificate).mock.calls[0][0]

    beforeEach(() => {
      mockCreateKey.mockResolvedValue({ keyId: 'kms-1', publicJwk: tenantPublicJwk })
      mockFindAllByQuery.mockResolvedValue([]) // no existing default
      mockSave.mockImplementation(({ content }) => ({ id: 'rec-1', content }))
      // The service root exists (it expires 2036-01-01)
      mockGlobalFindAllByQuery.mockResolvedValue([{ content: { keyId: 'root-key', certificateBase64: 'ROOTB64' } }])
      vi.spyOn(X509Certificate, 'fromEncodedCertificate').mockReturnValue(buildCert() as never)
      leaf = buildCert()
      vi.mocked(createAccessCertificate).mockResolvedValue({ certificate: { der: new Uint8Array([1, 2, 3]) } } as never)
      vi.spyOn(X509Certificate, 'fromRawCertificate').mockReturnValue(leaf as never)
    })

    test('mints a P-256 key in the tenant store and an access certificate under the service root, then persists it', async () => {
      const identity = await service.provision(tenantAgent, { clientIdPrefix: 'x509_hash' })

      expect(mockCreateKey).toHaveBeenCalledWith({ type: { kty: 'EC', crv: 'P-256' } })
      expect(mockCreateCertificate).not.toHaveBeenCalled() // nothing is self-signed in the tenant store
      expect(mockDidsCreate).not.toHaveBeenCalled() // a signer is a key and a certificate, not a DID

      expect(accessCertificateOptions()).toMatchObject({
        policy: 'NCP-l-eudiwrp',
        ...accessCertificate, // the operator's organisation, not the tenant or the caller
        subjectPublicKey: tenantPublicJwk,
        issuerCertificate: 'ROOTB64',
        signatureAlgorithm: 'ES256',
      })
      expect(X509Certificate.fromRawCertificate).toHaveBeenCalledWith(new Uint8Array([1, 2, 3]))
      expect(leaf.keyId).toBe('kms-1') // signing linkage bound onto the cert

      const saveArg = mockSave.mock.calls[0][0]
      expect(saveArg.tags).toMatchObject({
        recordType: 'x509-signer',
        clientIdPrefix: 'x509_hash',
        isDefault: 'true',
      })
      expect(saveArg.content).toEqual({
        purpose: 'request-signing',
        clientIdPrefix: 'x509_hash',
        keyId: 'kms-1',
        certificateBase64: 'BASE64_CERT',
        fingerprint: 'abcd1234',
        isDefault: true,
        createdAt: expect.any(String),
        notAfter: '2036-01-01T00:00:00.000Z',
      })

      expect(identity).toMatchObject({ id: 'rec-1', clientIdPrefix: 'x509_hash', keyId: 'kms-1' })
    })

    test('defaults to x509_hash, without a SAN dNSName', async () => {
      const identity = await service.provision(tenantAgent)

      expect(identity.clientIdPrefix).toBe('x509_hash')
      expect(accessCertificateOptions().dnsNames).toBeUndefined()
    })

    test('x509_san_dns: the SAN dNSName is the host of the verifier base URL', async () => {
      const identity = await service.provision(tenantAgent, { clientIdPrefix: 'x509_san_dns' })

      expect(identity.clientIdPrefix).toBe('x509_san_dns')
      expect(accessCertificateOptions().dnsNames).toEqual(['verifier.example.com'])
    })

    test('asks for no CRL distribution point and leaves the signature encoding at its default', async () => {
      await service.provision(tenantAgent)

      expect(accessCertificateOptions()).not.toHaveProperty('crlDistributionPoints')
      expect(accessCertificateOptions()).not.toHaveProperty('signatureEncoding')
    })

    test('signs with the root key in the root agent, and hands the package a plain copy of a pooled Buffer', async () => {
      const signature = Buffer.from('raw r||s signature')
      mockGlobalSign.mockResolvedValue({ signature })
      await service.provision(tenantAgent)

      const tbsCertificate = new Uint8Array([4, 5, 6])
      const signed = await accessCertificateOptions().signer(tbsCertificate)

      expect(mockGlobalSign).toHaveBeenCalledWith({ keyId: 'root-key', algorithm: 'ES256', data: tbsCertificate })
      expect(Buffer.isBuffer(signed)).toBe(false)
      expect(signed.buffer.byteLength).toBe(signature.length)
      expect(Buffer.from(signed).equals(signature)).toBe(true)
    })

    test.each([0, -7, 1.5, 365 * 10 + 1])('rejects validityDays %p before creating a key', async (validityDays) => {
      await expect(service.provision(tenantAgent, { validityDays })).rejects.toThrow(UnprocessableEntityException)
      expect(mockCreateKey).not.toHaveBeenCalled()
    })

    test.each(['x509_hash', 'x509_san_dns'] as const)(
      'refuses an %s certificate that would outlive the service root CA, before creating a key',
      async (clientIdPrefix) => {
        // the (mock) root expires 2036-01-01; ten years from now is later than that
        await expect(service.provision(tenantAgent, { clientIdPrefix, validityDays: 365 * 10 })).rejects.toThrow(
          /exceeds the service root CA lifetime/,
        )
        expect(mockCreateKey).not.toHaveBeenCalled()
        expect(createAccessCertificate).not.toHaveBeenCalled()
        expect(mockSave).not.toHaveBeenCalled()
      },
    )

    test('clears an existing default when provisioning a new default', async () => {
      const existing = { id: 'rec-old', content: { isDefault: true }, setTag: vi.fn() }
      mockFindAllByQuery.mockResolvedValue([existing])

      await service.provision(tenantAgent, { clientIdPrefix: 'x509_hash', makeDefault: true })

      expect(existing.setTag).toHaveBeenCalledWith('isDefault', 'false')
      expect(mockUpdate).toHaveBeenCalledWith(existing)
    })

    test('creates the service root with the first signer and reuses it afterwards', async () => {
      mockGlobalFindAllByQuery.mockResolvedValue([])
      // Stub PublicJwk wrapping so we don't need a fully-valid EC JWK in the mock.
      vi.spyOn(Kms.PublicJwk, 'fromPublicJwk').mockReturnValue({})
      mockGlobalCreateKey.mockResolvedValue({ keyId: 'root-key', publicJwk: { kty: 'EC', crv: 'P-256' } })
      const root = buildCert()
      root.toString.mockReturnValue('NEWROOTB64')
      mockGlobalCreateCertificate.mockResolvedValue(root)
      mockGlobalSave.mockResolvedValue({ id: 'root-rec' })

      await service.provision(tenantAgent)

      expect(mockGlobalCreateCertificate).toHaveBeenCalledTimes(1)
      const rootOptions = mockGlobalCreateCertificate.mock.calls[0][0]
      expect(rootOptions.extensions.keyUsage).toEqual({
        usages: [X509KeyUsage.KeyCertSign, X509KeyUsage.CrlSign],
        markAsCritical: true,
      })
      expect(rootOptions.extensions.basicConstraints).toMatchObject({ ca: true })
      expect(accessCertificateOptions().issuerCertificate).toBe('NEWROOTB64')

      // the root is found from now on: no second key, no second root certificate
      mockGlobalFindAllByQuery.mockResolvedValue([{ content: { keyId: 'root-key', certificateBase64: 'NEWROOTB64' } }])
      await service.provision(tenantAgent)

      expect(mockGlobalCreateKey).toHaveBeenCalledTimes(1)
      expect(mockGlobalCreateCertificate).toHaveBeenCalledTimes(1)
    })
  })

  describe('loadSigningCertificate', () => {
    test('throws when no matching identity exists', async () => {
      mockFindAllByQuery.mockResolvedValue([])

      await expect(service.loadSigningCertificate(tenantAgent, { clientIdPrefix: 'x509_hash' })).rejects.toThrow(
        UnprocessableEntityException,
      )
    })

    test('loads the default identity and re-attaches the keyId', async () => {
      const parsed = { keyId: undefined as string | undefined, data: { notAfter: new Date('2036-01-01T00:00:00Z') } }
      const spy = vi.spyOn(X509Certificate, 'fromEncodedCertificate').mockReturnValue(parsed as never)
      mockFindAllByQuery.mockResolvedValue([{ id: 'rec-1', content: { certificateBase64: 'B64', keyId: 'kms-1' } }])

      const cert = await service.loadSigningCertificate(tenantAgent, { clientIdPrefix: 'x509_hash' })

      expect(spy).toHaveBeenCalledWith('B64')
      expect(cert.keyId).toBe('kms-1')
    })

    test('loads a specific identity by certificateId', async () => {
      const parsed = { keyId: undefined as string | undefined, data: { notAfter: new Date('2036-01-01T00:00:00Z') } }
      const spy = vi.spyOn(X509Certificate, 'fromEncodedCertificate').mockReturnValue(parsed as never)
      mockFindById.mockResolvedValue({
        id: 'rec-9',
        content: { certificateBase64: 'B9', keyId: 'kms-9', purpose: 'request-signing', clientIdPrefix: 'x509_hash' },
      })

      const cert = await service.loadSigningCertificate(tenantAgent, {
        clientIdPrefix: 'x509_hash',
        certificateId: 'rec-9',
      })

      expect(mockFindById).toHaveBeenCalledWith('rec-9')
      expect(spy).toHaveBeenCalledWith('B9')
      expect(cert.keyId).toBe('kms-9')
    })

    test('a certificateId naming a record of another purpose (an IACA, a DSC…) is not found, never signed with', async () => {
      const spy = vi.spyOn(X509Certificate, 'fromEncodedCertificate')
      mockFindById.mockResolvedValue({
        id: 'iaca-rec',
        content: { certificateBase64: 'IACA', keyId: 'iaca-key', purpose: 'mdoc-iaca' },
      })

      await expect(
        service.loadSigningCertificate(tenantAgent, { clientIdPrefix: 'x509_san_dns', certificateId: 'iaca-rec' }),
      ).rejects.toThrow(NotFoundException)
      expect(spy).not.toHaveBeenCalled()
    })
  })

  describe('getServiceRootCertificate', () => {
    test('returns the root certificate + fingerprint when provisioned', async () => {
      const parsed = { getThumbprintInHex: vi.fn().mockResolvedValue('rootfp') }
      vi.spyOn(X509Certificate, 'fromEncodedCertificate').mockReturnValue(parsed as never)
      mockGlobalFindAllByQuery.mockResolvedValue([{ content: { certificateBase64: 'ROOTB64', keyId: 'root-key' } }])

      expect(await service.getServiceRootCertificate()).toEqual({ certificateBase64: 'ROOTB64', fingerprint: 'rootfp' })
    })

    test('returns null when no root CA exists', async () => {
      mockGlobalFindAllByQuery.mockResolvedValue([])
      expect(await service.getServiceRootCertificate()).toBeNull()
    })
  })

  describe('issueServiceRootSignedCertificate', () => {
    test('signs a generic leaf under the service root and returns it + the root cert', async () => {
      // existing root CA in the global store
      const rootParsed = { publicJwk: { marker: 'root-pub' }, keyId: undefined as string | undefined }
      vi.spyOn(X509Certificate, 'fromEncodedCertificate').mockReturnValue(rootParsed as never)
      mockGlobalFindAllByQuery.mockResolvedValue([{ content: { keyId: 'root-key', certificateBase64: 'ROOTB64' } }])
      const leaf = buildCert()
      mockGlobalCreateCertificate.mockResolvedValue(leaf)

      const result = await service.issueServiceRootSignedCertificate({
        subjectPublicKey: { marker: 'leaf-pub' } as never,
        commonName: 'Heka Scheme Trust List Signer',
      })

      const opts = mockGlobalCreateCertificate.mock.calls[0][0]
      expect(opts.authorityKey).toEqual({ marker: 'root-pub' }) // signed by the root key
      expect(opts.subjectPublicKey).toEqual({ marker: 'leaf-pub' }) // caller key is the subject
      expect(opts.subject).toMatchObject({ commonName: 'Heka Scheme Trust List Signer' })
      expect(opts.extensions.keyUsage).toEqual({ usages: [X509KeyUsage.DigitalSignature], markAsCritical: true })
      expect(opts.extensions.basicConstraints).toEqual({ ca: false })
      expect(opts.extensions.subjectAlternativeName).toBeUndefined()
      expect(mockGlobalCreateKey).not.toHaveBeenCalled() // reuses the existing root
      expect(result).toEqual({ certificate: leaf, rootCertificateBase64: 'ROOTB64' })
    })

    test('puts the requested dNSName and URI into the SAN', async () => {
      vi.spyOn(X509Certificate, 'fromEncodedCertificate').mockReturnValue({ publicJwk: {} } as never)
      mockGlobalFindAllByQuery.mockResolvedValue([{ content: { keyId: 'root-key', certificateBase64: 'ROOTB64' } }])
      mockGlobalCreateCertificate.mockResolvedValue(buildCert())

      await service.issueServiceRootSignedCertificate({
        subjectPublicKey: {} as never,
        commonName: 'issuer.example',
        sanDnsName: 'issuer.example',
        sanUri: 'https://issuer.example/oid4vci/issuer-1',
      })

      expect(mockGlobalCreateCertificate.mock.calls[0][0].extensions.subjectAlternativeName).toEqual({
        name: [
          { type: 'dns', value: 'issuer.example' },
          { type: 'url', value: 'https://issuer.example/oid4vci/issuer-1' },
        ],
      })
    })
  })

  describe('get', () => {
    test('returns the identity when present', async () => {
      mockFindById.mockResolvedValue({
        id: 'rec-1',
        content: { purpose: 'request-signing', clientIdPrefix: 'x509_hash', keyId: 'kms-1' },
      })

      const identity = await service.get(tenantAgent, 'rec-1')

      expect(identity).toMatchObject({ id: 'rec-1', clientIdPrefix: 'x509_hash', keyId: 'kms-1' })
    })

    test('throws NotFound when the id is unknown', async () => {
      mockFindById.mockResolvedValue(null)
      await expect(service.get(tenantAgent, 'missing')).rejects.toThrow(NotFoundException)
    })

    test('throws NotFound for a record that is not a signer', async () => {
      mockFindById.mockResolvedValue({ id: 'x', content: { purpose: 'something-else' } })
      await expect(service.get(tenantAgent, 'x')).rejects.toThrow(NotFoundException)
    })
  })

  describe('setDefault', () => {
    test('clears the previous default and marks this identity as default', async () => {
      const target = {
        id: 'rec-2',
        content: { purpose: 'request-signing', clientIdPrefix: 'x509_hash', keyId: 'kms-2', isDefault: false },
        setTag: vi.fn(),
      }
      const prior = { id: 'rec-1', content: { isDefault: true }, setTag: vi.fn() }
      mockFindById.mockResolvedValue(target)
      mockFindAllByQuery.mockResolvedValue([prior]) // clearDefault lookup

      const result = await service.setDefault(tenantAgent, 'rec-2')

      expect(prior.setTag).toHaveBeenCalledWith('isDefault', 'false')
      expect(target.setTag).toHaveBeenCalledWith('isDefault', 'true')
      expect(mockUpdate).toHaveBeenCalledWith(target)
      expect(result).toMatchObject({ id: 'rec-2', isDefault: true })
    })

    test('throws NotFound when the id is unknown', async () => {
      mockFindById.mockResolvedValue(null)
      await expect(service.setDefault(tenantAgent, 'missing')).rejects.toThrow(NotFoundException)
    })
  })

  describe('rotate', () => {
    beforeEach(() => {
      mockCreateKey.mockResolvedValue({ keyId: 'new-key', publicJwk: { kty: 'EC', crv: 'P-256', kid: 'new-key' } })
      mockFindAllByQuery.mockResolvedValue([]) // no existing default during reprovision
      mockSave.mockImplementation(({ content }) => ({ id: 'rec-new', content }))
      mockGlobalFindAllByQuery.mockResolvedValue([{ content: { keyId: 'root-key', certificateBase64: 'ROOTB64' } }])
      vi.spyOn(X509Certificate, 'fromEncodedCertificate').mockReturnValue(buildCert() as never)
      vi.mocked(createAccessCertificate).mockResolvedValue({ certificate: { der: new Uint8Array([1]) } } as never)
      vi.spyOn(X509Certificate, 'fromRawCertificate').mockReturnValue(buildCert() as never)
    })

    test('reissues a fresh key + cert, carries the prefix and the default flag, and retires the old record + key', async () => {
      mockFindById.mockResolvedValue({
        id: 'rec-old',
        content: { purpose: 'request-signing', clientIdPrefix: 'x509_san_dns', keyId: 'old-key', isDefault: true },
      })

      const identity = await service.rotate(tenantAgent, 'rec-old', {})

      expect(mockCreateKey).toHaveBeenCalledWith({ type: { kty: 'EC', crv: 'P-256' } }) // fresh key minted
      expect(vi.mocked(createAccessCertificate).mock.calls[0][0].dnsNames).toEqual(['verifier.example.com'])
      expect(mockSave.mock.calls[0][0].content).toMatchObject({ clientIdPrefix: 'x509_san_dns', isDefault: true })
      expect(mockDeleteById).toHaveBeenCalledWith('rec-old') // old record retired
      expect(mockDeleteKey).toHaveBeenCalledWith({ keyId: 'old-key' }) // old key removed
      expect(mockDidsCreate).not.toHaveBeenCalled()
      expect(identity).toMatchObject({ id: 'rec-new', clientIdPrefix: 'x509_san_dns', keyId: 'new-key' })
    })

    test('a signer that was not the default stays that way', async () => {
      mockFindById.mockResolvedValue({
        id: 'rec-old',
        content: { purpose: 'request-signing', clientIdPrefix: 'x509_hash', keyId: 'old-key', isDefault: false },
      })

      await service.rotate(tenantAgent, 'rec-old', {})

      expect(mockSave.mock.calls[0][0].content).toMatchObject({ clientIdPrefix: 'x509_hash', isDefault: false })
      expect(mockDeleteById).toHaveBeenCalledWith('rec-old')
    })

    test('throws NotFound when the identity is absent', async () => {
      mockFindById.mockResolvedValue(null)
      await expect(service.rotate(tenantAgent, 'missing', {})).rejects.toThrow(NotFoundException)
    })
  })

  describe('delete', () => {
    test('removes the record and best-effort deletes the KMS key', async () => {
      mockFindById.mockResolvedValue({ id: 'rec-1', content: { purpose: 'request-signing', keyId: 'kms-1' } })
      mockDeleteKey.mockResolvedValue(true)

      await service.delete(tenantAgent, 'rec-1')

      expect(mockDeleteById).toHaveBeenCalledWith('rec-1')
      expect(mockDeleteKey).toHaveBeenCalledWith({ keyId: 'kms-1' })
    })

    test('still resolves when KMS key deletion fails (best-effort)', async () => {
      mockFindById.mockResolvedValue({ id: 'rec-1', content: { purpose: 'request-signing', keyId: 'kms-1' } })
      mockDeleteKey.mockRejectedValue(new Error('key gone'))

      await expect(service.delete(tenantAgent, 'rec-1')).resolves.toBeUndefined()
      expect(mockDeleteById).toHaveBeenCalledWith('rec-1')
    })

    test('throws NotFound when the identity is absent', async () => {
      mockFindById.mockResolvedValue(null)
      await expect(service.delete(tenantAgent, 'missing')).rejects.toThrow(NotFoundException)
    })
  })
})
