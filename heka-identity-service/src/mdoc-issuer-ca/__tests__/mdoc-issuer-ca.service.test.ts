import { GenericRecordsApi, Kms, X509Api, X509Certificate, X509ExtendedKeyUsage, X509KeyUsage } from '@credo-ts/core'
import { createMock } from '@golevelup/ts-vitest'
import { BadRequestException, ConflictException } from '@nestjs/common'

import { Agent } from 'common/agent'

import { ID_ETSI_QCT_PID_OID, MDL_DOCUMENT_SIGNER_EKU_OID } from '../certificate-profiles'
import { buildEuDsc, buildEuIaca } from '../eu-certificate-builder'
import { MdocIssuerCaService } from '../mdoc-issuer-ca.service'

// Mock the EU certificate builder (real @owf/x509 + KMS) so this stays a pure unit test; the builder itself
// is covered by eu-certificate-builder.test.ts.
vi.mock('../eu-certificate-builder', () => ({
  buildEuIaca: vi.fn(),
  buildEuDsc: vi.fn(),
}))

const POLICY_OID = '1.3.6.1.4.1.99999.2'
const DAY_MS = 24 * 60 * 60 * 1000

describe('MdocIssuerCaService', () => {
  let service: MdocIssuerCaService
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let agentContext: any
  let globalAgent: Agent

  const mockCreateKey = vi.fn()
  const mockCreateCertificate = vi.fn()
  const mockSave = vi.fn()
  const mockFindAllByQuery = vi.fn()
  const mockUpdate = vi.fn()
  const mockGlobalFindAllByQuery = vi.fn()
  const mockGlobalSave = vi.fn()
  const mockGlobalUpdate = vi.fn()

  const kmsApi = { createKey: mockCreateKey }
  const x509Api = { createCertificate: mockCreateCertificate }
  const recordsApi = { save: mockSave, findAllByQuery: mockFindAllByQuery, update: mockUpdate }

  let iacaRecords: Array<{ id: string; content: Record<string, unknown> }>
  let dscRecords: Array<{ id: string; content: Record<string, unknown>; setTag: ReturnType<typeof vi.fn> }>

  const buildCert = (overrides: Record<string, unknown> = {}) => ({
    keyId: undefined as string | undefined,
    publicJwk: { marker: 'cert-public-jwk' },
    getThumbprintInHex: vi.fn().mockResolvedValue('fp-abc'),
    toString: vi.fn().mockReturnValue('CERT_B64'),
    ...overrides,
  })

  const iacaContent = (overrides: Record<string, unknown> = {}) => ({
    keyId: 'iaca-key',
    certificateBase64: 'IACA_B64',
    fingerprint: 'iaca-fp',
    commonName: 'Heka mDL IACA',
    country: 'US',
    authorityName: 'Heka',
    docType: 'org.iso.18013.5.1.mDL',
    createdAt: '2026-01-01T00:00:00.000Z',
    notAfter: '2031-01-01T00:00:00.000Z',
    ...overrides,
  })

  beforeEach(() => {
    vi.clearAllMocks()
    iacaRecords = []
    dscRecords = []

    mockFindAllByQuery.mockImplementation((query: { recordType: string; isCurrent?: string }) => {
      if (query.recordType === 'mdoc-iaca') return Promise.resolve(iacaRecords)
      if (query.recordType === 'mdoc-dsc') {
        return Promise.resolve(query.isCurrent === 'true' ? dscRecords.filter((r) => r.content.isCurrent) : dscRecords)
      }
      return Promise.resolve([])
    })
    mockGlobalFindAllByQuery.mockResolvedValue([])
    // Simulate Askar persistence so records saved in one step are visible to the next (e.g. ensure()).
    mockSave.mockImplementation(
      ({ content, tags }: { content: Record<string, unknown>; tags?: { recordType?: string } }) => {
        const record = { id: 'new-rec', content, setTag: vi.fn() }
        if (tags?.recordType === 'mdoc-iaca') iacaRecords.push(record)
        else if (tags?.recordType === 'mdoc-dsc') dscRecords.push(record)
        return record
      },
    )

    vi.spyOn(Kms.PublicJwk, 'fromPublicJwk').mockReturnValue({})

    globalAgent = createMock<Agent>({
      genericRecords: { findAllByQuery: mockGlobalFindAllByQuery, save: mockGlobalSave, update: mockGlobalUpdate },
      agencyConfig: {
        mdocIssuerCountry: 'US',
        mdocIssuerAuthority: 'Heka',
        mdocDefaultDocType: 'org.iso.18013.5.1.mDL',
      },
    })
    service = new MdocIssuerCaService(globalAgent, {
      appEndpoint: 'https://heka.example',
    } as never)

    agentContext = {
      contextCorrelationId: 'tenant-1',
      resolve: vi.fn((token: unknown) =>
        token === Kms.KeyManagementApi
          ? kmsApi
          : token === X509Api
            ? x509Api
            : token === GenericRecordsApi
              ? recordsApi
              : undefined,
      ),
    }
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe('provisionIaca', () => {
    beforeEach(() => {
      mockCreateKey.mockResolvedValue({ keyId: 'iaca-key', publicJwk: { kty: 'EC', crv: 'P-256' } })
    })

    test('mints a self-signed CA cert + key, persists it, and mirrors the public cert to the registry', async () => {
      const cert = buildCert()
      mockCreateCertificate.mockResolvedValue(cert)

      const iaca = await service.provisionIaca(agentContext)

      expect(mockCreateKey).toHaveBeenCalledWith({ type: { kty: 'EC', crv: 'P-256' } })

      const certOpts = mockCreateCertificate.mock.calls[0][0]
      expect(certOpts.subjectPublicKey).toBeUndefined() // self-signed
      expect(certOpts.extensions.basicConstraints).toEqual({ ca: true, pathLenConstraint: 0, markAsCritical: true })
      expect(certOpts.extensions.keyUsage).toEqual({
        usages: [X509KeyUsage.KeyCertSign, X509KeyUsage.CrlSign],
        markAsCritical: true,
      })
      expect(certOpts.issuer).toMatchObject({
        commonName: 'Heka mDL IACA',
        countryName: 'US',
        organizationalUnit: 'Heka',
      })

      expect(cert.keyId).toBe('iaca-key') // signing linkage bound onto the cert

      const tenantSave = mockSave.mock.calls[0][0]
      expect(tenantSave.tags).toMatchObject({ recordType: 'mdoc-iaca' })
      expect(tenantSave.content).toMatchObject({
        keyId: 'iaca-key',
        certificateBase64: 'CERT_B64',
        fingerprint: 'fp-abc',
        docType: 'org.iso.18013.5.1.mDL',
      })

      // mirrored to the GLOBAL registry keyed by the tenant context id
      const registrySave = mockGlobalSave.mock.calls[0][0]
      expect(registrySave.tags).toMatchObject({ recordType: 'mdoc-iaca-registry', tenantContextId: 'tenant-1' })
      expect(registrySave.content).toMatchObject({ tenantContextId: 'tenant-1', certificateBase64: 'CERT_B64' })

      expect(iaca).toMatchObject({ id: 'new-rec', keyId: 'iaca-key', commonName: 'Heka mDL IACA' })
    })

    test('honors per-tenant overrides', async () => {
      mockCreateCertificate.mockResolvedValue(buildCert())

      await service.provisionIaca(agentContext, { country: 'DE', authorityName: 'Acme', commonName: 'Acme IACA' })

      const certOpts = mockCreateCertificate.mock.calls[0][0]
      expect(certOpts.issuer).toMatchObject({ commonName: 'Acme IACA', countryName: 'DE', organizationalUnit: 'Acme' })
    })

    test.each([0, -1, 1.5, 456, 365 * 9 + 1])(
      'rejects validityDays %p before minting anything',
      async (validityDays) => {
        await expect(service.provisionIaca(agentContext, { validityDays })).rejects.toThrow(BadRequestException)
        expect(mockCreateKey).not.toHaveBeenCalled()
      },
    )

    test('accepts one DSC lifetime, 457 days, as the shortest IACA', async () => {
      mockCreateCertificate.mockResolvedValue(buildCert())
      await service.provisionIaca(agentContext, { validityDays: 457 })
      const { validity } = mockCreateCertificate.mock.calls[0][0] as { validity: { notBefore: Date; notAfter: Date } }
      expect(validity.notAfter.getTime() - Date.now()).toBeGreaterThan(456 * DAY_MS)
    })

    test('accepts the ISO 18013-5 / AAMVA maximum of 9 years', async () => {
      mockCreateCertificate.mockResolvedValue(buildCert())
      await service.provisionIaca(agentContext, { validityDays: 365 * 9 })
      const { validity } = mockCreateCertificate.mock.calls[0][0] as { validity: { notBefore: Date; notAfter: Date } }
      expect(validity.notAfter.getTime() - validity.notBefore.getTime()).toBeGreaterThan(365 * 9 * 24 * 3600 * 1000)
    })

    test('is idempotent — returns the existing IACA without minting a new one', async () => {
      iacaRecords = [{ id: 'iaca-rec', content: iacaContent() }]

      const iaca = await service.provisionIaca(agentContext)

      expect(mockCreateKey).not.toHaveBeenCalled()
      expect(mockCreateCertificate).not.toHaveBeenCalled()
      expect(iaca).toMatchObject({ id: 'iaca-rec', keyId: 'iaca-key' })
    })

    describe('with an existing IACA', () => {
      // provisioned for 1826 days: 2026-01-01 to 2031-01-01
      beforeEach(() => {
        iacaRecords = [{ id: 'iaca-rec', content: iacaContent({ profile: 'mdl-us' }) }]
      })

      test('returns it for a body whose every named value equals its own, `mdl` naming `mdl-us`', async () => {
        const iaca = await service.provisionIaca(agentContext, {
          commonName: 'Heka mDL IACA',
          country: 'US',
          authorityName: 'Heka',
          docType: 'org.iso.18013.5.1.mDL',
          validityDays: 1826,
          profile: 'mdl',
        })

        expect(iaca).toMatchObject({ id: 'iaca-rec' })
        expect(mockCreateKey).not.toHaveBeenCalled()
      })

      test('a null value names nothing', async () => {
        const options = { country: null, docType: null } as unknown as Record<string, unknown>
        await expect(service.provisionIaca(agentContext, options)).resolves.toMatchObject({ id: 'iaca-rec' })
      })

      test.each([
        ['profile', { profile: 'eudi-eaa' }, "its profile is 'mdl-us' (the request names 'eudi-eaa')"],
        ['validityDays', { validityDays: 900 }, "its validityDays is '1826' (the request names '900')"],
        ['docType', { docType: 'eu.europa.ec.eudi.pid.1' }, "its docType is 'org.iso.18013.5.1.mDL'"],
      ])('refuses a different %s with 409, saying what the issuer has', async (_label, options, message) => {
        const provision = service.provisionIaca(agentContext, options)

        await expect(provision).rejects.toThrow(ConflictException)
        await expect(provision).rejects.toThrow(message)
        await expect(provision).rejects.toThrow("an issuer can't be changed")
        expect(mockCreateKey).not.toHaveBeenCalled()
      })

      test('a value it has none of, or one that cannot be compared, counts as different', async () => {
        await expect(
          service.provisionIaca(agentContext, { organizationIdentifier: 'VATDE-0123456789' }),
        ).rejects.toThrow("its organizationIdentifier is not known (the request names 'VATDE-0123456789')")

        // a record whose validity is no whole number of days after its creation
        iacaRecords = [{ id: 'iaca-rec', content: iacaContent({ createdAt: '2026-01-01T00:00:01.000Z' }) }]
        await expect(service.provisionIaca(agentContext, { validityDays: 1826 })).rejects.toThrow(ConflictException)
        // an unknown profile name
        await expect(service.provisionIaca(agentContext, { profile: 'mdl-xx' })).rejects.toThrow(ConflictException)
      })
    })

    test('concurrent first provisions of a tenant create one IACA', async () => {
      mockCreateCertificate.mockResolvedValue(buildCert())
      // a key store as slow as a real one, so that both calls look before either saves
      mockCreateKey.mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5))
        return { keyId: 'iaca-key', publicJwk: { kty: 'EC', crv: 'P-256' } }
      })

      const [first, second] = await Promise.all([
        service.provisionIaca(agentContext),
        service.provisionIaca(agentContext),
      ])

      expect(mockCreateKey).toHaveBeenCalledTimes(1)
      expect(iacaRecords).toHaveLength(1)
      expect(mockGlobalSave).toHaveBeenCalledTimes(1)
      expect(second.keyId).toBe(first.keyId)
    })
  })

  describe('issueDsc', () => {
    beforeEach(() => {
      mockCreateKey.mockResolvedValue({ keyId: 'dsc-key', publicJwk: { kty: 'EC', crv: 'P-256' } })
      vi.spyOn(X509Certificate, 'fromEncodedCertificate').mockImplementation(
        () => ({ keyId: undefined, publicJwk: { marker: 'parsed-iaca' } }) as never,
      )
    })

    test('throws 400 when no IACA is provisioned (no silent mint)', async () => {
      await expect(service.issueDsc(agentContext)).rejects.toThrow(BadRequestException)
      expect(mockCreateCertificate).not.toHaveBeenCalled()
    })

    test("a DSC never ends after its IACA's notAfter", async () => {
      const iacaNotAfter = new Date(Date.now() + 200 * DAY_MS).toISOString()
      iacaRecords = [{ id: 'iaca-rec', content: iacaContent({ notAfter: iacaNotAfter }) }]
      mockCreateCertificate.mockResolvedValue(buildCert())

      const dsc = await service.issueDsc(agentContext)

      const { validity } = mockCreateCertificate.mock.calls[0][0] as { validity: { notAfter: Date } }
      expect(validity.notAfter.toISOString()).toBe(iacaNotAfter)
      expect(dsc.notAfter).toBe(iacaNotAfter)
    })

    test('a DSC is issued for its full lifetime under an IACA that outlives it', async () => {
      iacaRecords = [{ id: 'iaca-rec', content: iacaContent() }]
      mockCreateCertificate.mockResolvedValue(buildCert())
      const before = Date.now()

      await service.issueDsc(agentContext)

      const { validity } = mockCreateCertificate.mock.calls[0][0] as { validity: { notAfter: Date } }
      expect(validity.notAfter.getTime()).toBeGreaterThanOrEqual(before + 457 * DAY_MS)
    })

    test('refuses with 400 under an expired IACA, before minting anything', async () => {
      iacaRecords = [{ id: 'iaca-rec', content: iacaContent({ notAfter: '2026-01-02T00:00:00.000Z' }) }]

      await expect(service.issueDsc(agentContext)).rejects.toThrow(BadRequestException)
      await expect(service.issueDsc(agentContext)).rejects.toThrow(/expired on 2026-01-02T00:00:00.000Z/)
      expect(mockCreateKey).not.toHaveBeenCalled()
      expect(mockCreateCertificate).not.toHaveBeenCalled()
    })

    test('mints a DSC signed by the IACA with the mDL EKU, retiring the prior current DSC', async () => {
      iacaRecords = [{ id: 'iaca-rec', content: iacaContent() }]
      const prior = { id: 'dsc-old', content: { isCurrent: true }, setTag: vi.fn() }
      dscRecords = [prior]
      mockCreateCertificate.mockResolvedValue(buildCert())

      const dsc = await service.issueDsc(agentContext)

      const certOpts = mockCreateCertificate.mock.calls[0][0]
      expect(certOpts.subjectPublicKey).toBeDefined() // CA-signed (not self-signed)
      expect(certOpts.extensions.keyUsage).toEqual({ usages: [X509KeyUsage.DigitalSignature], markAsCritical: true })
      expect(certOpts.extensions.extendedKeyUsage).toEqual({
        usages: [X509ExtendedKeyUsage.MdlDs],
        markAsCritical: true,
      })
      expect(certOpts.extensions.basicConstraints).toBeUndefined() // end-entity
      expect(certOpts.extensions.authorityKeyIdentifier).toEqual({ include: true })

      // prior current DSC retained but cleared from active signing
      expect(prior.setTag).toHaveBeenCalledWith('isCurrent', 'false')
      expect(mockUpdate).toHaveBeenCalledWith(prior)

      const dscSave = mockSave.mock.calls[0][0]
      expect(dscSave.tags).toMatchObject({ recordType: 'mdoc-dsc', isCurrent: 'true' })
      expect(dscSave.content).toMatchObject({ keyId: 'dsc-key', iacaId: 'iaca-rec', isCurrent: true })
      expect(dsc).toMatchObject({ id: 'new-rec', keyId: 'dsc-key', iacaId: 'iaca-rec' })
    })
  })

  describe('loadCurrentDsc', () => {
    beforeEach(() => {
      mockCreateKey.mockResolvedValue({ keyId: 'dsc-new', publicJwk: { kty: 'EC', crv: 'P-256' } })
      vi.spyOn(X509Certificate, 'fromEncodedCertificate').mockImplementation(
        (b64: string) => ({ keyId: undefined, publicJwk: { marker: b64 } }) as never,
      )
    })

    test('throws 400 when no IACA is provisioned', async () => {
      await expect(service.loadCurrentDsc(agentContext)).rejects.toThrow(BadRequestException)
    })

    test('returns the current DSC with its keyId re-attached when still valid', async () => {
      iacaRecords = [{ id: 'iaca-rec', content: iacaContent() }]
      dscRecords = [
        {
          id: 'dsc-rec',
          content: {
            keyId: 'dsc-cur',
            certificateBase64: 'DSC_B64',
            isCurrent: true,
            notAfter: '2031-01-01T00:00:00.000Z',
          },
          setTag: vi.fn(),
        },
      ]

      const cert = await service.loadCurrentDsc(agentContext)

      expect(mockCreateCertificate).not.toHaveBeenCalled()
      expect(cert.keyId).toBe('dsc-cur')
    })

    test('issues a DSC when none exists yet (IACA present)', async () => {
      iacaRecords = [{ id: 'iaca-rec', content: iacaContent() }]
      mockCreateCertificate.mockResolvedValue(buildCert())

      const cert = await service.loadCurrentDsc(agentContext)

      expect(mockCreateCertificate).toHaveBeenCalledTimes(1)
      expect(cert.keyId).toBe('dsc-new')
    })

    test('reissues when the current DSC is within the renewal window', async () => {
      iacaRecords = [{ id: 'iaca-rec', content: iacaContent() }]
      const soon = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString()
      dscRecords = [
        {
          id: 'dsc-rec',
          content: { keyId: 'dsc-cur', certificateBase64: 'DSC_B64', isCurrent: true, notAfter: soon },
          setTag: vi.fn(),
        },
      ]
      mockCreateCertificate.mockResolvedValue(buildCert())

      const cert = await service.loadCurrentDsc(agentContext)

      expect(mockCreateCertificate).toHaveBeenCalledTimes(1)
      expect(cert.keyId).toBe('dsc-new')
    })

    test.each([
      ['366 days', 366, false],
      ['364 days', 364, true],
    ])(
      'a DSC with %s left: replaced only once it no longer covers an mdoc validity of 365 days',
      async (_label, days, replaced) => {
        iacaRecords = [{ id: 'iaca-rec', content: iacaContent() }]
        dscRecords = [
          {
            id: 'dsc-rec',
            content: {
              keyId: 'dsc-cur',
              certificateBase64: 'DSC_B64',
              isCurrent: true,
              notAfter: new Date(Date.now() + days * DAY_MS).toISOString(),
            },
            setTag: vi.fn(),
          },
        ]
        mockCreateCertificate.mockResolvedValue(buildCert())

        const cert = await service.loadCurrentDsc(agentContext)

        expect(mockCreateCertificate).toHaveBeenCalledTimes(replaced ? 1 : 0)
        expect(cert.keyId).toBe(replaced ? 'dsc-new' : 'dsc-cur')
      },
    )

    test('a DSC that ends with its IACA is kept while it is valid, and replaced once it has expired', async () => {
      const iacaNotAfter = new Date(Date.now() + 100 * DAY_MS).toISOString()
      iacaRecords = [{ id: 'iaca-rec', content: iacaContent({ notAfter: iacaNotAfter }) }]
      const current = {
        id: 'dsc-rec',
        content: { keyId: 'dsc-cur', certificateBase64: 'DSC_B64', isCurrent: true, notAfter: iacaNotAfter },
        setTag: vi.fn(),
      }
      dscRecords = [current]
      mockCreateCertificate.mockResolvedValue(buildCert())

      // a new DSC would end no later: no DSC per request
      expect((await service.loadCurrentDsc(agentContext)).keyId).toBe('dsc-cur')
      expect((await service.loadCurrentDsc(agentContext)).keyId).toBe('dsc-cur')
      expect(mockCreateCertificate).not.toHaveBeenCalled()

      current.content.notAfter = new Date(Date.now() - 1000).toISOString()
      iacaRecords = [{ id: 'iaca-rec', content: iacaContent({ notAfter: current.content.notAfter }) }]
      await expect(service.loadCurrentDsc(agentContext)).rejects.toThrow(/expired on/)
    })

    test('serializes concurrent first-issuance requests so only one DSC is minted', async () => {
      iacaRecords = [{ id: 'iaca-rec', content: iacaContent() }]
      mockCreateCertificate.mockResolvedValue(buildCert())

      await Promise.all([service.loadCurrentDsc(agentContext), service.loadCurrentDsc(agentContext)])

      expect(mockCreateKey).toHaveBeenCalledTimes(1) // single DSC key minted despite two concurrent calls
      expect(mockCreateCertificate).toHaveBeenCalledTimes(1)
    })
  })

  describe('a rotation at the same time as another rotation or a renewal', () => {
    const dscEndingIn = (days: number) => ({
      id: 'dsc-old',
      content: {
        keyId: 'dsc-old',
        certificateBase64: 'DSC_B64',
        isCurrent: true,
        notAfter: new Date(Date.now() + days * DAY_MS).toISOString(),
      },
      setTag: vi.fn(),
    })
    const currentDscs = () => dscRecords.filter((record) => record.content.isCurrent)

    beforeEach(() => {
      iacaRecords = [{ id: 'iaca-rec', content: iacaContent() }]
      mockCreateKey.mockResolvedValue({ keyId: 'dsc-new', publicJwk: { kty: 'EC', crv: 'P-256' } })
      mockCreateCertificate.mockResolvedValue(buildCert())
      vi.spyOn(X509Certificate, 'fromEncodedCertificate').mockImplementation(
        () => ({ keyId: undefined, publicJwk: { marker: 'parsed-iaca' } }) as never,
      )
      // a record store whose writes take a moment, as a real one's do
      mockUpdate.mockImplementation(() => new Promise((resolve) => setTimeout(resolve, 5)))
    })

    afterEach(() => {
      mockUpdate.mockReset()
    })

    test('two rotations leave one current DSC', async () => {
      dscRecords = [dscEndingIn(400)]

      await Promise.all([service.issueDsc(agentContext), service.issueDsc(agentContext)])

      expect(mockCreateCertificate).toHaveBeenCalledTimes(2)
      expect(currentDscs()).toHaveLength(1)
    })

    test('a rotation during the renewal of a DSC near its end leaves one current DSC', async () => {
      dscRecords = [dscEndingIn(5)]

      await Promise.all([service.loadCurrentDsc(agentContext), service.issueDsc(agentContext)])

      expect(currentDscs()).toHaveLength(1)
    })
  })

  describe('ensure', () => {
    test('provisions the IACA and a current DSC', async () => {
      mockCreateKey
        .mockResolvedValueOnce({ keyId: 'iaca-key', publicJwk: {} }) // IACA
        .mockResolvedValueOnce({ keyId: 'dsc-key', publicJwk: {} }) // DSC
      mockCreateCertificate.mockResolvedValue(buildCert())
      vi.spyOn(X509Certificate, 'fromEncodedCertificate').mockImplementation(
        () => ({ keyId: undefined, publicJwk: { marker: 'parsed' } }) as never,
      )

      const { iaca, dsc } = await service.ensureIssuer(agentContext)

      expect(iaca).toMatchObject({ keyId: 'iaca-key' })
      expect(dsc).toMatchObject({ keyId: 'dsc-key', isCurrent: true })
    })
  })

  describe('getIaca / listDsc', () => {
    test('getIaca returns null when none provisioned', async () => {
      expect(await service.getIaca(agentContext)).toBeNull()
    })

    test('listDsc returns DSCs with the current one first', async () => {
      dscRecords = [
        { id: 'd1', content: { isCurrent: false, notAfter: '2031-01-01T00:00:00.000Z' }, setTag: vi.fn() },
        { id: 'd2', content: { isCurrent: true, notAfter: '2031-01-01T00:00:00.000Z' }, setTag: vi.fn() },
      ]

      const dscs = await service.listDsc(agentContext)

      expect(dscs.map((d) => d.id)).toEqual(['d2', 'd1'])
    })
  })

  describe('EU/EUDI profile routing', () => {
    const euCert = (b64: string, fp: string) => ({
      keyId: undefined as string | undefined,
      getThumbprintInHex: vi.fn().mockResolvedValue(fp),
      toString: vi.fn().mockReturnValue(b64),
    })

    beforeEach(() => {
      mockCreateKey.mockResolvedValue({ keyId: 'eu-iaca-key', publicJwk: { kty: 'EC', crv: 'P-256' } })
      vi.mocked(buildEuIaca).mockResolvedValue(euCert('EU_IACA_B64', 'eu-fp') as never)
      vi.mocked(buildEuDsc).mockResolvedValue(euCert('EU_DSC_B64', 'eu-dsc-fp') as never)
    })

    test('provisionIaca throws when the EU profile lacks an organizationIdentifier', async () => {
      await expect(
        service.provisionIaca(agentContext, { profile: 'eudi-pid', certificatePolicyOid: POLICY_OID }),
      ).rejects.toThrow(BadRequestException)
      expect(buildEuIaca).not.toHaveBeenCalled()
    })

    test('provisionIaca throws when the EU profile lacks a certificate-policy OID (EN 319 412-2 §4.3.3)', async () => {
      await expect(
        service.provisionIaca(agentContext, { profile: 'eudi-pid', organizationIdentifier: 'VATDE-0123456789' }),
      ).rejects.toThrow(/certificate-policy OID/)
      expect(buildEuIaca).not.toHaveBeenCalled()
    })

    test('provisionIaca routes to the EU builder (not the Credo path) and stores profile, organizationIdentifier and policy', async () => {
      await service.provisionIaca(agentContext, {
        profile: 'eudi-pid',
        organizationIdentifier: 'VATDE-0123456789',
        certificatePolicyOid: POLICY_OID,
      })

      expect(buildEuIaca).toHaveBeenCalledTimes(1)
      expect(mockCreateCertificate).not.toHaveBeenCalled() // the Credo X509Api path is not used
      expect(vi.mocked(buildEuIaca).mock.calls[0][1].dn).toMatchObject({
        organizationIdentifier: 'VATDE-0123456789',
        commonName: 'Heka PID IACA',
      })

      const tenantSave = mockSave.mock.calls[0][0]
      expect(tenantSave.content).toMatchObject({
        profile: 'eudi-pid',
        organizationIdentifier: 'VATDE-0123456789',
        certificatePolicyOid: POLICY_OID,
        certificateBase64: 'EU_IACA_B64',
      })
    })

    test('issueDsc builds a TS 119 412-6 PID sign/seal certificate: policies, QcType pid, AIA → the IACA download, no EKU', async () => {
      iacaRecords = [
        {
          id: 'iaca-rec',
          content: iacaContent({
            profile: 'eudi-pid',
            organizationIdentifier: 'VATDE-0123456789',
            certificatePolicyOid: POLICY_OID,
            fingerprint: 'eu-iaca-fp',
          }),
        },
      ]
      vi.spyOn(X509Certificate, 'fromEncodedCertificate').mockImplementation(
        () => ({ keyId: undefined, publicJwk: { marker: 'parsed-iaca' } }) as never,
      )
      mockCreateKey.mockResolvedValue({ keyId: 'eu-dsc-key', publicJwk: { kty: 'EC', crv: 'P-256' } })

      const dsc = await service.issueDsc(agentContext)

      expect(buildEuDsc).toHaveBeenCalledTimes(1)
      expect(mockCreateCertificate).not.toHaveBeenCalled()
      expect(vi.mocked(buildEuDsc).mock.calls[0][1]).toMatchObject({
        // the IACA signs: its certificate gives the issuer name, its tenant KMS key the signature
        issuerCertificate: 'IACA_B64',
        issuerKeyId: 'iaca-key',
        subjectDn: { organizationIdentifier: 'VATDE-0123456789', commonName: 'Heka PID DSC' },
        extendedKeyUsage: undefined,
        certificatePolicyOids: [POLICY_OID],
        qcTypes: [ID_ETSI_QCT_PID_OID],
        authorityInfoAccessCaIssuers: 'https://heka.example/mdoc-issuers/certificates/eu-iaca-fp',
      })
      expect(dsc).toMatchObject({ keyId: 'eu-dsc-key', iacaId: 'iaca-rec', isCurrent: true })
    })

    test('issueDsc under the EU mDL profile keeps the critical ISO mdlDS EKU and adds the EU bits, without a QcType', async () => {
      iacaRecords = [
        {
          id: 'iaca-rec',
          content: iacaContent({
            profile: 'mdl-eu',
            organizationIdentifier: 'VATDE-0123456789',
            certificatePolicyOid: POLICY_OID,
          }),
        },
      ]
      vi.spyOn(X509Certificate, 'fromEncodedCertificate').mockImplementation(
        () => ({ keyId: undefined, publicJwk: { marker: 'parsed-iaca' } }) as never,
      )
      mockCreateKey.mockResolvedValue({ keyId: 'eu-dsc-key', publicJwk: { kty: 'EC', crv: 'P-256' } })

      await service.issueDsc(agentContext)

      expect(vi.mocked(buildEuDsc).mock.calls[0][1]).toMatchObject({
        subjectDn: { commonName: 'Heka mDL DSC' },
        extendedKeyUsage: { oids: [MDL_DOCUMENT_SIGNER_EKU_OID], critical: true },
        certificatePolicyOids: [POLICY_OID],
        qcTypes: undefined,
      })
    })

    test('issueDsc refuses an EU IACA without a certificate-policy OID anywhere', async () => {
      iacaRecords = [
        { id: 'iaca-rec', content: iacaContent({ profile: 'eudi-pid', organizationIdentifier: 'VATDE-0123456789' }) },
      ]
      vi.spyOn(X509Certificate, 'fromEncodedCertificate').mockImplementation(
        () => ({ keyId: undefined, publicJwk: { marker: 'parsed-iaca' } }) as never,
      )
      mockCreateKey.mockResolvedValue({ keyId: 'eu-dsc-key', publicJwk: { kty: 'EC', crv: 'P-256' } })

      await expect(service.issueDsc(agentContext)).rejects.toThrow(/certificate-policy OID/)
      expect(buildEuDsc).not.toHaveBeenCalled()
    })
  })

  describe('findRegisteredIacaCertificate (the AIA caIssuers target)', () => {
    const der = Buffer.from('3003020100', 'hex') // any DER bytes — the registry stores public certs verbatim

    test('serves a registered IACA by its recorded fingerprint', async () => {
      mockGlobalFindAllByQuery.mockResolvedValue([
        { content: { certificateBase64: der.toString('base64'), fingerprint: 'recorded-fp' } },
      ])

      expect(Buffer.from((await service.findRegisteredIacaCertificate('RECORDED-FP'))!)).toEqual(der)
      expect(await service.findRegisteredIacaCertificate('unknown')).toBeNull()
    })

    test('iacaCertificateLocation is the public route under the app endpoint', () => {
      expect(service.iacaCertificateLocation('abc')).toBe('https://heka.example/mdoc-issuers/certificates/abc')
    })
  })
})
