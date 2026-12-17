import { Kms, TypedArrayEncoder, X509Certificate } from '@credo-ts/core'
import { createMock } from '@golevelup/ts-vitest'
import { verifyJades } from '@owf/eudi-jades'
import { validateLote } from '@owf/eudi-lote'

import { Agent } from 'common/agent'
import { Logger } from 'common/logger'
import { SDJWT_ISSUER_REGISTRY_RECORD_TYPE } from 'sdjwt-vc-issuer'
import { ManagedCertificateService, X509SignerService } from 'x509-signing'

import { startInMemoryAgent } from '../../__tests__/in-memory-agent'
import { EU_LOTE_SERVICE_TYPE } from '../eu-service-types'
import { IACA_REGISTRY_RECORD_TYPE } from '../iaca-registry'
import { HEKA_LOTE, SchemeTrustListService } from '../scheme-trust-list.service'

/** The TS 119 612 service type of a provider of electronic attestations of attributes. */
const EAA_SERVICE_TYPE = 'http://uri.etsi.org/TrstSvc/Svctype/EAA'
/** The TS 119 612 (clause 5.5.4) status of a granted service. */
const GRANTED_STATUS = 'http://uri.etsi.org/TrstSvc/TrustedList/Svcstatus/granted'
/** ETSI TS 119 612's `id-tsl-kp-tslSigning`. */
const TSL_SIGNING_OID = '0.4.0.2231.3.0'

type Service = {
  ServiceInformation: {
    ServiceName?: { value: string }[]
    ServiceTypeIdentifier?: string
    ServiceStatus?: string
    ServiceDigitalIdentity?: { X509Certificates?: { val: string }[] }
    ServiceInformationExtensions?: Record<string, unknown>[]
  }
}
type Entity = {
  TrustedEntityInformation: { TEName: { value: string }[] }
  TrustedEntityServices: Service[]
}

const decodePart = (jws: string, index: 0 | 1) =>
  JSON.parse(Buffer.from(jws.split('.')[index], 'base64url').toString('utf8')) as unknown
const decodeHeader = (jws: string) => decodePart(jws, 0) as Record<string, unknown>
const decodePayload = (jws: string) =>
  decodePart(jws, 1) as {
    LoTE: { ListAndSchemeInformation: Record<string, unknown>; TrustedEntitiesList?: Entity[] }
  }
const entitiesOf = (jws: string): Entity[] => decodePayload(jws).LoTE.TrustedEntitiesList ?? []
const servicesOf = (jws: string): Service[] => entitiesOf(jws).flatMap((entity) => entity.TrustedEntityServices)
const certsOf = (jws: string): string[] =>
  servicesOf(jws).flatMap((service) =>
    (service.ServiceInformation.ServiceDigitalIdentity?.X509Certificates ?? []).map((certificate) => certificate.val),
  )

type IacaEntry = { tenantContextId: string; certificateBase64: string; authorityName: string; docType: string }
type SdJwtIssuerEntry = { tenantContextId: string; certificateBase64: string; issuerUrl: string }

/**
 * Real keys, certificates and records in an in-memory Askar store: the service root, the list signer's leaf
 * and its key are the service's own, and the registries are generic records as their writers leave them.
 */
describe('SchemeTrustListService — the Heka scheme trust lists', () => {
  const agents: Agent[] = []
  let iacaA: string
  let iacaB: string
  let sdJwtA: string
  let sdJwtA2: string
  let partner: string

  const selfSigned = async (agent: Agent, commonName: string): Promise<string> => {
    const key = await agent.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const certificate = await agent.x509.createCertificate({
      authorityKey: Kms.PublicJwk.fromPublicJwk(key.publicJwk),
      issuer: { commonName },
    })
    return certificate.toString('base64')
  }

  beforeAll(async () => {
    const fixtures = await startInMemoryAgent()
    iacaA = await selfSigned(fixtures, 'Tenant A IACA')
    iacaB = await selfSigned(fixtures, 'Tenant B IACA')
    sdJwtA = await selfSigned(fixtures, 'Tenant A SD-JWT issuer')
    sdJwtA2 = await selfSigned(fixtures, 'Tenant A second SD-JWT issuer')
    partner = await selfSigned(fixtures, 'Partner Issuer CA')
    await fixtures.shutdown()
  })

  afterEach(async () => {
    for (const agent of agents.splice(0)) await agent.shutdown()
  })

  const build = async (
    options: {
      iacas?: IacaEntry[]
      sdJwtIssuers?: SdJwtIssuerEntry[]
      partnerCertificates?: string[]
      pointers?: { location: string; signerCertificates: string[] }[]
    } = {},
  ) => {
    const agent = await startInMemoryAgent({
      trustListSchemeOperator: 'Heka',
      trustListPartnerCertificates: options.partnerCertificates ?? [],
      trustListPointers: options.pointers ?? [],
    })
    agents.push(agent)
    const addIaca = (iaca: IacaEntry) =>
      agent.genericRecords.save({
        content: { ...iaca, country: 'DE' },
        tags: { recordType: IACA_REGISTRY_RECORD_TYPE },
      })
    for (const iaca of options.iacas ?? []) await addIaca(iaca)
    for (const issuer of options.sdJwtIssuers ?? []) {
      await agent.genericRecords.save({ content: issuer, tags: { recordType: SDJWT_ISSUER_REGISTRY_RECORD_TYPE } })
    }
    const x509SignerService = new X509SignerService(agent)
    const managed = new ManagedCertificateService(x509SignerService, createMock<Logger>())
    const service = new SchemeTrustListService(agent, managed, x509SignerService, createMock<Logger>())
    const serviceRoot = async () => {
      const root = await x509SignerService.getServiceRootCertificate()
      if (!root) throw new Error('The service root does not exist yet')
      return X509Certificate.fromEncodedCertificate(root.certificateBase64)
    }
    return { agent, service, addIaca, serviceRoot }
  }

  /** A `verifyJades` callback that verifies the signature with the key of `certificate`, whatever the JWS names. */
  const verifiedWithKeyOf =
    (agent: Agent, certificate: X509Certificate): Parameters<typeof verifyJades>[0]['verifyJwsCallback'] =>
    async (_signer, { signingInputBytes, signature }) => {
      const publicJwk = certificate.publicJwk.toJson()
      const { verified } = await agent.kms.verify({
        key: { publicJwk },
        algorithm: 'ES256',
        data: signingInputBytes,
        signature: TypedArrayEncoder.fromBase64Url(signature),
      })
      return verified ? { verified, signerJwk: publicJwk } : { verified }
    }

  test('a list is a compact JAdES signature by the list signer leaf: schema-valid, no typ, x5c without the root', async () => {
    const { agent, service, serviceRoot } = await build({
      iacas: [{ tenantContextId: 'tenant-a', certificateBase64: iacaA, authorityName: 'Tenant A', docType: 'd' }],
    })
    const jws = await service.getList('eaa-providers')
    const root = await serviceRoot()

    const header = decodeHeader(jws)
    expect(header).toEqual({ alg: 'ES256', x5c: [expect.any(String)], iat: expect.any(Number) })
    const leaf = X509Certificate.fromEncodedCertificate((header.x5c as string[])[0])
    expect(leaf.subject).toBe('CN=Heka Scheme Trust List Signer')
    expect(leaf.issuer).toBe(root.subject) // not self-signed: the service root issued it
    // what tells the list signer apart from the other certificates under the root
    expect(leaf.extendedKeyUsage).toEqual([TSL_SIGNING_OID])
    await expect(
      agent.x509.validateCertificateChain({
        certificateChain: [leaf.toString('base64')],
        trustedCertificates: [root.toString('base64')],
      }),
    ).resolves.toHaveLength(2)

    // The TS 119 602 schema in strict mode
    expect(validateLote(decodePayload(jws))).toMatchObject({ valid: true, issues: [] })

    const verified = await verifyJades({ jws, verifyJwsCallback: verifiedWithKeyOf(agent, leaf) })
    expect(verified.signer).toMatchObject({ method: 'x5c', x5c: [leaf.toString('base64')] })
    await expect(verifyJades({ jws, verifyJwsCallback: verifiedWithKeyOf(agent, root) })).rejects.toThrow(
      'Error during verification of the JWS.',
    )
  })

  test('eaa-providers: one entity per tenant (IACA + SD-JWT issuers), partners tagged as such, the TS 119 612 EAA service type throughout', async () => {
    const { service, serviceRoot } = await build({
      iacas: [
        {
          tenantContextId: 'tenant-a',
          certificateBase64: iacaA,
          authorityName: 'Tenant A',
          docType: 'org.iso.18013.5.1.mDL',
        },
        {
          tenantContextId: 'tenant-b',
          certificateBase64: iacaB,
          authorityName: 'Tenant B',
          docType: 'eu.europa.ec.eudi.pid.1',
        },
      ],
      sdJwtIssuers: [
        { tenantContextId: 'tenant-a', certificateBase64: sdJwtA, issuerUrl: 'https://heka.example/oid4vci/issuer-1' },
        { tenantContextId: 'tenant-a', certificateBase64: sdJwtA2, issuerUrl: 'https://heka.example/oid4vci/issuer-2' },
      ],
      partnerCertificates: [partner],
    })
    const jws = await service.getList('eaa-providers')

    const { LoTE } = decodePayload(jws)
    expect(LoTE.ListAndSchemeInformation).toMatchObject({
      LoTEType: HEKA_LOTE.type['eaa-providers'],
      SchemeOperatorName: [{ lang: 'en', value: 'Heka' }],
      StatusDeterminationApproach: HEKA_LOTE.statusDeterminationApproach,
      LoTESequenceNumber: 1,
    })

    const entities = entitiesOf(jws)
    expect(new Set(entities.map((entity) => entity.TrustedEntityInformation.TEName[0].value))).toEqual(
      new Set(['Tenant A', 'Tenant B', 'CN=Partner Issuer CA']),
    )
    const tenantA = entities.find((entity) => entity.TrustedEntityInformation.TEName[0].value === 'Tenant A')
    // the IACA and one service per SD-JWT VC issuer of the tenant, named by the issuer URL
    expect(
      new Set(tenantA?.TrustedEntityServices.map((entry) => entry.ServiceInformation.ServiceName?.[0].value)),
    ).toEqual(
      new Set([
        'mdoc issuer CA (IACA)',
        'SD-JWT VC issuer (https://heka.example/oid4vci/issuer-1)',
        'SD-JWT VC issuer (https://heka.example/oid4vci/issuer-2)',
      ]),
    )
    // the EU-profile `TEInformationURI` values are no Heka claim to make
    for (const entity of entities) expect(entity.TrustedEntityInformation).not.toHaveProperty('TEInformationURI')

    const services = servicesOf(jws)
    expect(services.map((entry) => entry.ServiceInformation.ServiceTypeIdentifier)).toEqual(
      Array(5).fill(EAA_SERVICE_TYPE),
    )
    expect(services.map((entry) => entry.ServiceInformation.ServiceStatus)).toEqual(Array(5).fill(GRANTED_STATUS))
    expect(new Set(certsOf(jws))).toEqual(new Set([iacaA, iacaB, sdJwtA, sdJwtA2, partner]))

    const membership = (certificate: string) =>
      services.find(
        (entry) => entry.ServiceInformation.ServiceDigitalIdentity?.X509Certificates?.[0].val === certificate,
      )?.ServiceInformation.ServiceInformationExtensions?.[0]
    expect(membership(iacaA)).toEqual({
      type: HEKA_LOTE.membershipExtension,
      origin: 'tenant',
      formats: ['mso_mdoc'],
      docTypes: ['org.iso.18013.5.1.mDL'],
    })
    expect(membership(sdJwtA)).toMatchObject({ origin: 'tenant', formats: ['dc+sd-jwt'] })
    expect(membership(partner)).toMatchObject({ origin: 'partner' })
    // never the service root among the issuer anchors
    expect(certsOf(jws)).not.toContain((await serviceRoot()).toString('base64'))
  })

  test('wrpac-providers: the service root as the scheme access-certificate authority; empty until the root exists', async () => {
    const { service, serviceRoot } = await build()
    // The root comes into being with the list signer, after the first list's entities were collected
    expect(entitiesOf(await service.getList('wrpac-providers'))).toEqual([])

    const jws = await service.getList('wrpac-providers')
    const services = servicesOf(jws)
    expect(services).toHaveLength(1)
    expect(services[0].ServiceInformation.ServiceTypeIdentifier).toBe(EU_LOTE_SERVICE_TYPE.wrpacIssuance)
    expect(services[0].ServiceInformation.ServiceTypeIdentifier).toBe(
      'http://uri.etsi.org/19602/SvcType/WRPAC/Issuance',
    )
    expect(services[0].ServiceInformation.ServiceStatus).toBe(GRANTED_STATUS)
    expect(certsOf(jws)).toEqual([(await serviceRoot()).toString('base64')])
    expect(services[0].ServiceInformation.ServiceInformationExtensions?.[0]).toMatchObject({ origin: 'operator' })
    expect(entitiesOf(jws)[0].TrustedEntityInformation).not.toHaveProperty('TEInformationURI')
    expect(decodePayload(jws).LoTE.ListAndSchemeInformation).toMatchObject({
      LoTEType: HEKA_LOTE.type['wrpac-providers'],
      LoTESequenceNumber: 2,
    })
    expect(validateLote(decodePayload(jws))).toMatchObject({ valid: true, issues: [] })
  })

  test('nothing is republished: no ingestion of upstream lists is involved, an empty scheme yields a list without entities', async () => {
    const { service } = await build()
    const jws = await service.getList('eaa-providers')
    expect(entitiesOf(jws)).toEqual([])
    expect(validateLote(decodePayload(jws))).toMatchObject({ valid: true })
  })

  test('caches while the content is unchanged and rebuilds (next sequence number) when a tenant is added', async () => {
    const { service, addIaca } = await build({
      iacas: [{ tenantContextId: 'tenant-a', certificateBase64: iacaA, authorityName: 'Tenant A', docType: 'd' }],
    })
    const first = await service.getList('eaa-providers')
    expect(await service.getList('eaa-providers')).toBe(first)

    await addIaca({ tenantContextId: 'tenant-b', certificateBase64: iacaB, authorityName: 'Tenant B', docType: 'd' })
    const second = await service.getList('eaa-providers')
    expect(second).not.toBe(first)
    expect(decodePayload(second).LoTE.ListAndSchemeInformation.LoTESequenceNumber).toBe(2)
    expect(new Set(certsOf(second))).toEqual(new Set([iacaA, iacaB]))
  })

  test('a stored list signer without the trusted list signing usage is replaced, and the sequence numbers continue', async () => {
    const { agent, service } = await build()
    // A signer record as a signer without the usage leaves it, with the counters of lists it has signed
    const managed = new ManagedCertificateService(new X509SignerService(agent), createMock<Logger>())
    const stored = await managed.ensureCertificate(agent.context, {
      recordType: 'scheme-trust-list-signer',
      commonName: 'Heka Scheme Trust List Signer',
    })
    expect(stored.certificate.extendedKeyUsage).toEqual([])
    stored.record.content = { ...stored.record.content, loteSequenceNumbers: { 'eaa-providers': 41 } }
    await agent.genericRecords.update(stored.record)

    const jws = await service.getList('eaa-providers')

    const leaf = X509Certificate.fromEncodedCertificate((decodeHeader(jws).x5c as string[])[0])
    expect(leaf.extendedKeyUsage).toEqual([TSL_SIGNING_OID])
    expect(leaf.equal(stored.certificate)).toBe(false)
    expect(decodePayload(jws).LoTE.ListAndSchemeInformation.LoTESequenceNumber).toBe(42)
    const records = await agent.genericRecords.findAllByQuery({ recordType: 'scheme-trust-list-signer' })
    expect(records.map((record) => record.id)).toEqual([stored.record.id])
    expect(decodePayload(await service.getList('wrpac-providers')).LoTE.ListAndSchemeInformation).toMatchObject({
      LoTESequenceNumber: 1,
    })
  })

  test('re-signs an unchanged list a day after its issue, so a served list has six days or more before its NextUpdate', async () => {
    const DAY_MS = 24 * 60 * 60 * 1000
    const issueDates = (jws: string) => {
      const { ListIssueDateTime, NextUpdate } = decodePayload(jws).LoTE.ListAndSchemeInformation as Record<
        string,
        string
      >
      return { issuedAt: Date.parse(ListIssueDateTime), nextUpdate: Date.parse(NextUpdate) }
    }
    const start = Date.now()
    vi.useFakeTimers({ toFake: ['Date'], now: start })
    try {
      const { service } = await build({
        iacas: [{ tenantContextId: 'tenant-a', certificateBase64: iacaA, authorityName: 'Tenant A', docType: 'd' }],
      })
      const first = await service.getList('eaa-providers')
      expect(issueDates(first).nextUpdate - issueDates(first).issuedAt).toBe(7 * DAY_MS)

      vi.setSystemTime(start + DAY_MS - 60_000)
      expect(await service.getList('eaa-providers')).toBe(first)

      vi.setSystemTime(start + DAY_MS + 60_000)
      const second = await service.getList('eaa-providers')
      expect(second).not.toBe(first)
      expect(decodePayload(second).LoTE.ListAndSchemeInformation.LoTESequenceNumber).toBe(2)
      expect(issueDates(second).issuedAt).toBe(start + DAY_MS + 60_000)
      expect(issueDates(second).nextUpdate).toBe(start + 8 * DAY_MS + 60_000)
      expect(certsOf(second)).toEqual(certsOf(first))
    } finally {
      vi.useRealTimers()
    }
  })

  test('index lists both scheme lists as application/jose and the configured external pointers; unknown ids are 404', async () => {
    const pointer = { location: 'https://ec.example/lote/pid-providers.jwt', signerCertificates: ['COMMISSION'] }
    const { service } = await build({ pointers: [pointer] })
    expect(service.getIndex()).toEqual({
      schemeOperator: 'Heka',
      lists: [
        {
          id: 'eaa-providers',
          loteType: HEKA_LOTE.type['eaa-providers'],
          path: '/trust-list/eaa-providers',
          mimeType: 'application/jose',
        },
        {
          id: 'wrpac-providers',
          loteType: HEKA_LOTE.type['wrpac-providers'],
          path: '/trust-list/wrpac-providers',
          mimeType: 'application/jose',
        },
      ],
      pointers: [pointer],
    })
    await expect(service.getList('qtsp-providers')).rejects.toThrow(/Unknown trust list/)
  })
})
