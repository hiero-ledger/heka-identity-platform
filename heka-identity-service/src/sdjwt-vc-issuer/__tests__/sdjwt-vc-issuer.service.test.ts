import { createMock } from '@golevelup/ts-vitest'
import { ConflictException } from '@nestjs/common'

import { Agent } from 'common/agent'
import { Logger } from 'common/logger'
import { ManagedCertificate, ManagedCertificateService, X509SignerService } from 'x509-signing'

import { startInMemoryAgent } from '../../__tests__/in-memory-agent'
import { readSdJwtIssuerRegistry, SDJWT_ISSUER_REGISTRY_RECORD_TYPE } from '../sdjwt-issuer-registry'
import { SdJwtVcIssuerService } from '../sdjwt-vc-issuer.service'

const ISSUER_URL = 'https://heka.example/oid4vci/issuer-1'

describe('SdJwtVcIssuerService', () => {
  let managedCertificateService: ManagedCertificateService
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const agentContext: any = { contextCorrelationId: 'tenant-1' }

  const leaf = { keyId: 'sdjwt-key', toString: () => 'LEAF-B64', data: { notAfter: new Date('2031-01-01T00:00:00Z') } }
  const managed = { keyId: 'sdjwt-key', certificate: leaf, root: {}, chain: [leaf], record: { id: 'rec-1' } }

  const buildService = (mirrored: { tenantContextId: string; certificateBase64: string; issuerUrl: string }[] = []) => {
    const genericRecords = {
      findAllByQuery: vi.fn().mockResolvedValue(mirrored.map((content) => ({ content }))),
      save: vi.fn(),
      update: vi.fn(),
    }
    const agent = createMock<Agent>({ genericRecords } as unknown as Partial<Agent>)
    return { service: new SdJwtVcIssuerService(agent, managedCertificateService), genericRecords }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    managedCertificateService = createMock<ManagedCertificateService>()
    vi.mocked(managedCertificateService.ensureCertificate).mockResolvedValue(managed as unknown as ManagedCertificate)
  })

  test('requests a leaf keyed by the issuer URL, with the URL as URI SAN, and returns the chain + iss', async () => {
    const { service, genericRecords } = buildService()

    const result = await service.loadIssuerCertificateChain(agentContext, ISSUER_URL)

    expect(managedCertificateService.ensureCertificate).toHaveBeenCalledWith(agentContext, {
      recordType: 'sdjwt-vc-issuer',
      tags: { issuerUrl: ISSUER_URL }, // one identity per tenant and issuer
      commonName: 'heka.example',
      sanUri: ISSUER_URL,
    })
    expect(result.issuerUrl).toBe(ISSUER_URL)
    expect(result.certificateChain).toEqual([leaf]) // the leaf, without the service root
    expect(result.certificateChain[0].keyId).toBe('sdjwt-key')
    // The public leaf is mirrored into the global SD-JWT issuer registry for the scheme trust list.
    const tags = { recordType: SDJWT_ISSUER_REGISTRY_RECORD_TYPE, tenantContextId: 'tenant-1', issuerUrl: ISSUER_URL }
    expect(genericRecords.findAllByQuery).toHaveBeenCalledWith(tags)
    expect(genericRecords.save).toHaveBeenCalledWith({
      content: {
        tenantContextId: 'tenant-1',
        issuerUrl: ISSUER_URL,
        certificateBase64: 'LEAF-B64',
        notAfter: '2031-01-01T00:00:00.000Z',
      },
      tags,
    })
  })

  test('does not rewrite the registry mirror when the mirrored certificate is unchanged', async () => {
    const { service, genericRecords } = buildService([
      { tenantContextId: 'tenant-1', certificateBase64: 'LEAF-B64', issuerUrl: ISSUER_URL },
    ])
    await service.loadIssuerCertificateChain(agentContext, ISSUER_URL)
    expect(genericRecords.save).not.toHaveBeenCalled()
    expect(genericRecords.update).not.toHaveBeenCalled()
  })

  test('replaces the mirrored certificate of the issuer after a renewal', async () => {
    const { service, genericRecords } = buildService([
      { tenantContextId: 'tenant-1', certificateBase64: 'OLD-LEAF-B64', issuerUrl: ISSUER_URL },
    ])
    await service.loadIssuerCertificateChain(agentContext, ISSUER_URL)
    expect(genericRecords.save).not.toHaveBeenCalled()
    expect(genericRecords.update).toHaveBeenCalledWith({
      content: expect.objectContaining({ certificateBase64: 'LEAF-B64', issuerUrl: ISSUER_URL }),
    })
  })

  test('refuses with 409 an issuer URL that another tenant holds, before any certificate', async () => {
    const { service, genericRecords } = buildService([
      { tenantContextId: 'tenant-2', certificateBase64: 'OTHER-LEAF-B64', issuerUrl: ISSUER_URL },
    ])

    const load = service.loadIssuerCertificateChain(agentContext, ISSUER_URL)

    await expect(load).rejects.toThrow(ConflictException)
    await expect(load).rejects.toThrow(
      `The credential issuer identifier ${ISSUER_URL} belongs to an issuer of another wallet`,
    )
    expect(genericRecords.findAllByQuery).toHaveBeenCalledWith({
      recordType: SDJWT_ISSUER_REGISTRY_RECORD_TYPE,
      issuerUrl: ISSUER_URL,
    })
    expect(managedCertificateService.ensureCertificate).not.toHaveBeenCalled()
    expect(genericRecords.save).not.toHaveBeenCalled()
  })
})

/** Real keys and certificates in an in-memory Askar store, signed and verified by Credo. */
describe('SdJwtVcIssuerService: the issuer certificate and `iss`', () => {
  // An issuer whose id is a DID has the DID in its URL
  const OTHER_ISSUER_URL = 'https://heka.example/oid4vci/did:key:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK'
  let agent: Agent
  let service: SdJwtVcIssuerService
  let rootBase64: string

  const sign = (issuer: string, { certificateChain }: { certificateChain: ManagedCertificate['chain'] }) =>
    agent.sdJwtVc.sign({
      payload: { vct: 'https://example.com/vct', given_name: 'Ada' },
      issuer: { method: 'x5c', x5c: certificateChain, issuer },
    })

  beforeAll(async () => {
    agent = await startInMemoryAgent()
    const x509SignerService = new X509SignerService(agent)
    service = new SdJwtVcIssuerService(agent, new ManagedCertificateService(x509SignerService, createMock<Logger>()))
    await service.loadIssuerCertificateChain(agent.context, ISSUER_URL)
    rootBase64 = (await x509SignerService.getServiceRootCertificate())?.certificateBase64 ?? ''
  })

  afterAll(async () => {
    await agent.shutdown()
  })

  test('the URI SAN of the leaf equals `iss`, and the chain carries no root', async () => {
    const { certificateChain, issuerUrl } = await service.loadIssuerCertificateChain(agent.context, ISSUER_URL)

    expect(issuerUrl).toBe(ISSUER_URL)
    expect(certificateChain).toHaveLength(1)
    expect(certificateChain[0].sanUriNames).toEqual([ISSUER_URL])
    expect(certificateChain[0].subject).toBe('CN=heka.example')
    expect(certificateChain[0].issuer).not.toBe(certificateChain[0].subject)
  })

  test('the leaf does not carry the trusted list signing usage, which only the list signer has', async () => {
    const { certificateChain } = await service.loadIssuerCertificateChain(agent.context, ISSUER_URL)

    expect(certificateChain[0].extendedKeyUsage).not.toContain('0.4.0.2231.3.0')
  })

  test('two issuers of one wallet get different leaves, each mirrored to the registry', async () => {
    const first = await service.loadIssuerCertificateChain(agent.context, ISSUER_URL)
    const second = await service.loadIssuerCertificateChain(agent.context, OTHER_ISSUER_URL)

    expect(second.certificateChain[0].sanUriNames).toEqual([OTHER_ISSUER_URL])
    expect(second.certificateChain[0].equal(first.certificateChain[0])).toBe(false)
    expect(second.certificateChain[0].publicJwk.keyId).not.toBe(first.certificateChain[0].publicJwk.keyId)
    // each issuer keeps its own identity: asking again returns the same leaves
    const again = await service.loadIssuerCertificateChain(agent.context, ISSUER_URL)
    expect(again.certificateChain[0].equal(first.certificateChain[0])).toBe(true)

    const registry = await readSdJwtIssuerRegistry(agent)
    expect(registry.map((entry) => [entry.tenantContextId, entry.issuerUrl, entry.certificateBase64]).sort()).toEqual(
      [first, second]
        .map(({ certificateChain, issuerUrl }) => [
          agent.context.contextCorrelationId,
          issuerUrl,
          certificateChain[0].toString('base64'),
        ])
        .sort(),
    )
  })

  test('concurrent first calls for an issuer leave one registry entry', async () => {
    const issuerUrl = 'https://heka.example/oid4vci/issuer-concurrent'

    const results = await Promise.all([1, 2, 3].map(() => service.loadIssuerCertificateChain(agent.context, issuerUrl)))

    const entries = (await readSdJwtIssuerRegistry(agent)).filter((entry) => entry.issuerUrl === issuerUrl)
    expect(entries).toHaveLength(1)
    expect(new Set(results.map(({ certificateChain }) => certificateChain[0].toString('base64')))).toEqual(
      new Set([entries[0].certificateBase64]),
    )
  })

  test('an issuer URL that another tenant holds is refused, and no certificate is issued for it', async () => {
    const issuerUrl = 'https://heka.example/oid4vci/shared-issuer-id'
    await agent.genericRecords.save({
      content: { tenantContextId: 'another-tenant', issuerUrl, certificateBase64: 'OTHER', notAfter: '2031-01-01Z' },
      tags: { recordType: SDJWT_ISSUER_REGISTRY_RECORD_TYPE, tenantContextId: 'another-tenant', issuerUrl },
    })

    await expect(service.loadIssuerCertificateChain(agent.context, issuerUrl)).rejects.toThrow(ConflictException)

    expect(await agent.genericRecords.findAllByQuery({ recordType: 'sdjwt-vc-issuer', issuerUrl })).toEqual([])
    const entries = (await readSdJwtIssuerRegistry(agent)).filter((entry) => entry.issuerUrl === issuerUrl)
    expect(entries.map((entry) => entry.tenantContextId)).toEqual(['another-tenant'])
  })

  test('Credo signs with the returned `iss` and verifies the credential against the service root', async () => {
    const identity = await service.loadIssuerCertificateChain(agent.context, ISSUER_URL)

    const { compact, header, payload } = await sign(identity.issuerUrl, identity)

    expect(payload.iss).toBe(ISSUER_URL)
    expect(header.x5c).toEqual([identity.certificateChain[0].toString('base64')])
    const verification = await agent.sdJwtVc.verify({ compactSdJwtVc: compact, trustedCertificates: [rootBase64] })
    expect(verification.isValid).toBe(true)
  })

  test.each([
    ['another issuer of the same wallet', OTHER_ISSUER_URL],
    ['the URL in another case', ISSUER_URL.replace('issuer-1', 'Issuer-1')],
    ['the URL with a trailing slash', `${ISSUER_URL}/`],
  ])('Credo refuses an `iss` that is %s: the URI SAN is compared as an exact string', async (_label, iss) => {
    const identity = await service.loadIssuerCertificateChain(agent.context, ISSUER_URL)

    await expect(sign(iss, identity)).rejects.toThrow("The 'iss' claim in the payload does not match a 'SAN-URI' name")
  })
})
