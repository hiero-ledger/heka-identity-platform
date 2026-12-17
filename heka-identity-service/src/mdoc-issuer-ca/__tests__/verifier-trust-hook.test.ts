import type { EuTrustedEntity } from '../eu-trust-anchor-ingestion.service'
import type { VerifierTrustSource } from '../verifier-trust-anchor.service'
import type { ConfigType } from '@nestjs/config'
import type ExpressConfig from 'config/express'

import { Kms, Mdoc } from '@credo-ts/core'
import { TenantAgent, TenantsApi, TenantsModule } from '@credo-ts/tenants'
import { createMock } from '@golevelup/ts-vitest'
import { ModuleRef } from '@nestjs/core'

import { Agent } from 'common/agent'
import { buildTrustedIssuersHook } from 'common/agent/agent.provider'
import { Logger } from 'common/logger'
import { SdJwtVcIssuerService } from 'sdjwt-vc-issuer'
import { ManagedCertificateService, X509SignerService } from 'x509-signing'

import { startInMemoryAgent } from '../../__tests__/in-memory-agent'
import { createTestCertificate } from '../../__tests__/test-certificates'
import { EuTrustAnchorIngestionService } from '../eu-trust-anchor-ingestion.service'
import { MdocIssuerCaService } from '../mdoc-issuer-ca.service'
import { VerifierTrustAnchorService } from '../verifier-trust-anchor.service'

const ISSUER_URL = 'https://heka.example/oid4vci/issuer-1'
const PID_VCT = 'urn:eudi:pid:1'
const DIPLOMA_VCT = 'https://heka.example/vct/diploma'
const MDL_DOCTYPE = 'org.iso.18013.5.1.mDL'

/**
 * The hook in a real Credo agent with the tenants module, on an in-memory Askar store: the function of the agent
 * provider is in the root agent's configuration, as in the service, and Credo itself signs and verifies. Only the
 * EU lists are stand-ins: what the ingestion would return is given to the service directly.
 */
describe("Verifier trust on Credo's `getTrustedIssuersForVerification` hook", () => {
  let agent: Agent
  let x509SignerService: X509SignerService
  let ingestion: EuTrustAnchorIngestionService
  /** The service the hook resolves, as `ModuleRef` would. A test sets the one with the sources it is about. */
  let service: VerifierTrustAnchorService
  let tenantId: string
  let serviceRoot: string
  let x5cPid: string
  let x5cDiploma: string
  let didSigned: string
  let mdoc: Mdoc

  const withTenant = <T>(work: (tenant: TenantAgent) => Promise<T>): Promise<T> =>
    agent.context.resolve(TenantsApi).withTenantAgent({ tenantId }, work)

  /** Build the service with these sources and EU entities, and make it the one the hook answers from. */
  const trust = (sources: VerifierTrustSource[], euEntities: EuTrustedEntity[] = []) => {
    Object.assign(agent.agencyConfig, { verifierTrustSources: sources })
    vi.mocked(ingestion.ingestLote).mockResolvedValue({
      lists: [{ location: 'https://ec.example/list', entities: euEntities }],
      failed: [],
    })
    service = new VerifierTrustAnchorService(agent, x509SignerService, ingestion, createMock<Logger>())
    return vi.spyOn(service, 'getTrustedIssuersForVerification')
  }

  beforeAll(async () => {
    const moduleRef = createMock<ModuleRef>({ get: vi.fn(() => service) as unknown as ModuleRef['get'] })
    agent = await startInMemoryAgent(
      {
        verifierTrustSources: [],
        verifierTrustRefreshSeconds: 86400,
        trustListPartnerCertificates: [(await createTestCertificate('Unrelated Partner CA')).base64],
        euPidCredentialTypes: ['eu.europa.ec.eudi.pid.1', PID_VCT],
        mdocIssuerProfile: 'mdl',
        mdocIssuerCountry: 'US',
        mdocIssuerAuthority: 'Heka',
        mdocDefaultDocType: MDL_DOCTYPE,
        mdocIssuerOrganizationIdentifier: '',
        mdocIssuerCertificatePolicyOid: '',
      },
      { tenants: new TenantsModule() },
      { getTrustedIssuersForVerification: buildTrustedIssuersHook(moduleRef) },
    )
    x509SignerService = new X509SignerService(agent)
    ingestion = createMock<EuTrustAnchorIngestionService>()
    trust([])

    // SD-JWT VCs of an issuer whose `x5c` leaf is under the service root, as a tenant's issuer has it
    const sdJwtIssuers = new SdJwtVcIssuerService(
      agent,
      new ManagedCertificateService(x509SignerService, createMock<Logger>()),
    )
    const { certificateChain, issuerUrl } = await sdJwtIssuers.loadIssuerCertificateChain(agent.context, ISSUER_URL)
    serviceRoot = (await x509SignerService.getServiceRootCertificate())?.certificateBase64 ?? ''
    const signX5c = async (vct: string) =>
      (
        await agent.sdJwtVc.sign({
          payload: { vct, given_name: 'Ada' },
          issuer: { method: 'x5c', x5c: certificateChain, issuer: issuerUrl },
        })
      ).compact
    x5cPid = await signX5c(PID_VCT)
    x5cDiploma = await signX5c(DIPLOMA_VCT)

    // An SD-JWT VC signed with a DID
    const didKey = await agent.kms.createKey({ type: { kty: 'OKP', crv: 'Ed25519' } })
    const { didState } = await agent.dids.create({ method: 'key', options: { keyId: didKey.keyId } })
    const did = didState.did ?? ''
    didSigned = (
      await agent.sdJwtVc.sign({
        payload: { vct: DIPLOMA_VCT, given_name: 'Ada' },
        issuer: { method: 'did', didUrl: `${did}#${did.replace('did:key:', '')}` },
      })
    ).compact

    // An mdoc of a tenant: the service provisions the tenant's IACA and document signer in the tenant's store
    tenantId = (await agent.context.resolve(TenantsApi).createTenant({ config: { label: 'Tenant A' } })).id
    const mdocIssuers = new MdocIssuerCaService(agent, {
      appEndpoint: 'https://heka.example',
    } as ConfigType<typeof ExpressConfig>)
    mdoc = await withTenant(async (tenant) => {
      await mdocIssuers.provisionIaca(tenant.context)
      const holderKey = await tenant.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
      const signed = await tenant.mdoc.sign({
        docType: MDL_DOCTYPE,
        validityInfo: { validUntil: new Date(Date.now() + 24 * 60 * 60 * 1000) },
        namespaces: { 'org.iso.18013.5.1': { family_name: 'Lovelace', given_name: 'Ada' } },
        issuerCertificate: await mdocIssuers.loadCurrentDsc(tenant.context),
        holderKey: Kms.PublicJwk.fromPublicJwk(holderKey.publicJwk),
      })
      return Mdoc.fromBase64Url(signed.base64Url)
    })
  })

  afterAll(() => agent.shutdown())

  describe('an SD-JWT VC with `x5c`', () => {
    test('verifies under the service root of the registry, and the hook is what Credo asked', async () => {
      const hook = trust(['registry'])

      const verification = await agent.sdJwtVc.verify({ compactSdJwtVc: x5cDiploma })

      expect(verification.isValid).toBe(true)
      expect(hook).toHaveBeenCalledWith(
        agent.context,
        expect.objectContaining({
          signer: expect.objectContaining({ method: 'x509' }),
          verification: expect.objectContaining({ type: 'credential' }),
        }),
      )
      await expect(hook.mock.results[0].value).resolves.toEqual({
        trustedIssuers: [{ method: 'x509', issuance: [serviceRoot] }],
      })
    })

    test.each([
      ['no source', [] as VerifierTrustSource[]],
      ['only a source that does not know its issuer', ['config'] as VerifierTrustSource[]],
    ])('is rejected with %s: the trust set is empty or foreign, and Credo asks no one else', async (_name, sources) => {
      const hook = trust(sources)

      const verification = await agent.sdJwtVc.verify({ compactSdJwtVc: x5cDiploma })

      expect(verification.isValid).toBe(false)
      expect(hook).toHaveBeenCalled()
    })

    test('of a PID type verifies under an EU PID provider, and one of another type does not', async () => {
      trust(['lote'], [{ category: 'pid', issuance: [serviceRoot] }])

      expect((await agent.sdJwtVc.verify({ compactSdJwtVc: x5cPid })).isValid).toBe(true)
      expect((await agent.sdJwtVc.verify({ compactSdJwtVc: x5cDiploma })).isValid).toBe(false)
    })

    test('of another type verifies under an EU attestation provider, and a PID does not', async () => {
      trust(['lote'], [{ category: 'pubEaa', issuance: [serviceRoot] }])

      expect((await agent.sdJwtVc.verify({ compactSdJwtVc: x5cDiploma })).isValid).toBe(true)
      expect((await agent.sdJwtVc.verify({ compactSdJwtVc: x5cPid })).isValid).toBe(false)
    })
  })

  test('an SD-JWT VC signed with a DID still verifies, whatever the sources: the hook leaves it to Credo', async () => {
    for (const sources of [[], ['registry', 'config', 'lote']] as VerifierTrustSource[][]) {
      const hook = trust(sources)

      expect((await agent.sdJwtVc.verify({ compactSdJwtVc: didSigned })).isValid).toBe(true)
      expect(hook).toHaveBeenCalled()
      for (const result of hook.mock.results) await expect(result.value).resolves.toBeUndefined()
    }
  })

  describe('an mdoc of a tenant', () => {
    test('verifies under the IACA the tenant mirrored to the registry', async () => {
      trust(['registry'])

      await expect(agent.mdoc.verify(mdoc, {})).resolves.toEqual({ isValid: true })
    })

    test('is rejected with no source, and under the service root that anchors the SD-JWT VCs', async () => {
      trust([])
      await expect(agent.mdoc.verify(mdoc, {})).resolves.toMatchObject({ isValid: false })

      trust(['lote'], [{ category: 'qeaa', issuance: [serviceRoot] }])
      await expect(agent.mdoc.verify(mdoc, {})).resolves.toMatchObject({ isValid: false })
    })
  })

  describe("in a tenant's agent context", () => {
    test('a verification reaches the same hook, with the tenant context', async () => {
      const hook = trust(['registry'])

      const results = await withTenant(async (tenant) => {
        expect(tenant.context.contextCorrelationId).not.toBe(agent.context.contextCorrelationId)
        return {
          context: tenant.context,
          sdJwtVc: await tenant.sdJwtVc.verify({ compactSdJwtVc: x5cDiploma }),
          mdoc: await tenant.mdoc.verify(mdoc, {}),
        }
      })

      expect(results.sdJwtVc.isValid).toBe(true)
      expect(results.mdoc).toEqual({ isValid: true })
      expect(hook).toHaveBeenCalledTimes(2)
      for (const [context] of hook.mock.calls) expect(context).toBe(results.context)
    })

    test('a credential is rejected with an empty trust set, as in the root agent', async () => {
      trust([])

      const results = await withTenant(async (tenant) => ({
        sdJwtVc: await tenant.sdJwtVc.verify({ compactSdJwtVc: x5cDiploma }),
        mdoc: await tenant.mdoc.verify(mdoc, {}),
      }))

      expect(results.sdJwtVc.isValid).toBe(false)
      expect(results.mdoc).toMatchObject({ isValid: false })
    })
  })
})
