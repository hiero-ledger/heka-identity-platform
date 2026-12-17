import { getDomainFromUrl, JsonEncoder, Kms, X509Certificate, X509ExtendedKeyUsage, X509KeyUsage } from '@credo-ts/core'
import { OpenId4VcModule } from '@credo-ts/openid4vc'
import { createMock } from '@golevelup/ts-vitest'
import { NotFoundException, UnprocessableEntityException } from '@nestjs/common'
import { parseAccessCertificate, validateAccessCertificate } from '@owf/eudi-access-certificate'
import express from 'express'

import { Agent, TenantAgent } from 'common/agent'
import { Logger } from 'common/logger'

import { startInMemoryAgent } from '../../__tests__/in-memory-agent'
import { ManagedCertificateService } from '../managed-certificate.service'
import { X509SignerService } from '../x509-signer.service'
import { X509_CLIENT_ID_PREFIXES } from '../x509-signer.types'

const MS_PER_DAY = 24 * 60 * 60 * 1000
/** ETSI TS 119 612's `id-tsl-kp-tslSigning`. */
const TSL_SIGNING_OID = '0.4.0.2231.3.0'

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
const verificationEndpoint = 'https://verifier.example.com:8443/oid4vp'
const origin = 'https://verifier.example.com'

const isSelfSigned = (certificate: X509Certificate) => certificate.subject === certificate.issuer
const base64 = (certificate: X509Certificate) => certificate.toString('base64')

/**
 * The certificates the service issues under its root, with real keys in an in-memory Askar store: nothing is
 * mocked between `X509SignerService`, the access certificate package and Credo, OpenID4VP included.
 */
describe('certificates under the service root', () => {
  let agent: Agent
  let tenantAgent: TenantAgent
  let service: X509SignerService

  const serviceRoot = async () => {
    const root = await service.getServiceRootCertificate()
    if (!root) throw new Error('The service root does not exist yet')
    return X509Certificate.fromEncodedCertificate(root.certificateBase64)
  }

  /** A self-signed CA that has nothing to do with the service root. */
  const unrelatedRoot = async () => {
    const key = await agent.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    return agent.x509.createCertificate({
      authorityKey: Kms.PublicJwk.fromPublicJwk(key.publicJwk),
      issuer: { commonName: 'Unrelated Root CA' },
      extensions: { basicConstraints: { ca: true, markAsCritical: true } },
    })
  }

  beforeAll(async () => {
    agent = await startInMemoryAgent(
      { accessCertificate, oidConfig: { verificationEndpoint } },
      { openid4vc: new OpenId4VcModule({ app: express(), verifier: { baseUrl: verificationEndpoint } }) },
    )
    // One store plays both parts: the signer keys and records of a tenant, and the root key of the service
    tenantAgent = agent
    service = new X509SignerService(agent)
  })

  afterAll(async () => {
    await agent.shutdown()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  describe.each(X509_CLIENT_ID_PREFIXES)('the certificate of an %s request signer', (clientIdPrefix) => {
    let signerId: string
    let leaf: X509Certificate
    let root: X509Certificate

    beforeAll(async () => {
      const signer = await service.provision(tenantAgent, { clientIdPrefix })
      signerId = signer.id
      leaf = X509Certificate.fromEncodedCertificate(signer.certificateBase64)
      root = await serviceRoot()
    })

    test('is issued by the service root, never self-signed', () => {
      expect(isSelfSigned(leaf)).toBe(false)
      expect(leaf.issuer).toBe(root.subject)
      expect(leaf.authorityKeyIdentifier).toBe(root.subjectKeyIdentifier)
      expect(leaf.isCertificateAuthority).toBe(false)
      expect(leaf.keyUsage).toEqual([X509KeyUsage.DigitalSignature])
    })

    test('is a valid ETSI TS 119 411-8 access certificate', () => {
      expect(validateAccessCertificate(parseAccessCertificate(base64(leaf)))).toEqual({ valid: true, issues: [] })
    })

    test('names the configured organisation and its contact', () => {
      expect(leaf.subject).toBe('C=DE, O=Example Operator GmbH, 2.5.4.97=NTRDE-HRB123456, CN=Example Verifier')
      expect(leaf.sanUriNames).toEqual(['https://operator.example/support'])
    })

    test('carries the host of the service as SAN dNSName only for x509_san_dns', () => {
      expect(leaf.sanDnsNames).toEqual(clientIdPrefix === 'x509_san_dns' ? ['verifier.example.com'] : [])
      // the host Credo compares an x509_san_dns client id with: that of the response URL of a verifier
      expect(getDomainFromUrl(`${verificationEndpoint}/verifier-1/authorize?session=1`)).toBe('verifier.example.com')
    })

    test('has no CRL distribution point', () => {
      expect(leaf.crlDistributionPoints).toEqual([])
    })

    test('does not carry the trusted list signing usage, which only the list signer has', () => {
      expect(leaf.extendedKeyUsage).not.toContain(TSL_SIGNING_OID)
    })

    test('validates in Credo as the chain [leaf] against the service root, and not against another root', async () => {
      await expect(
        agent.x509.validateCertificateChain({ certificateChain: [base64(leaf)], trustedCertificates: [base64(root)] }),
      ).resolves.toHaveLength(2)
      await expect(
        agent.x509.validateCertificateChain({
          certificateChain: [base64(leaf)],
          trustedCertificates: [base64(await unrelatedRoot())],
        }),
      ).rejects.toThrow('No trusted certificate was found')
    })

    test('signs an OpenID4VP request that a Credo holder accepts with the root trusted or the leaf pinned', async () => {
      const { verifierId } = await agent.openid4vc.verifier.createVerifier()
      const certificate = await service.loadSigningCertificate(tenantAgent, { clientIdPrefix, certificateId: signerId })

      const { authorizationRequestObject } = await agent.openid4vc.verifier.createAuthorizationRequest({
        requestSigner: { method: 'x5c', x5c: [certificate], clientIdPrefix },
        verifierId,
        dcql: {
          query: {
            credentials: [{ id: 'id', format: 'dc+sd-jwt', meta: { vct_values: ['https://example.com/vct'] } }],
          },
        },
        version: 'v1',
        responseMode: 'dc_api.jwt',
        expectedOrigins: [origin],
      })

      // the signed request carries the leaf only: the root is the wallet's anchor
      const [header] = (authorizationRequestObject.request as string).split('.')
      expect(JsonEncoder.fromBase64Url(header).x5c).toEqual([base64(leaf)])

      const resolve = (trustedCertificates: string[]) =>
        agent.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(authorizationRequestObject, {
          origin,
          trustedCertificates,
        })
      for (const trusted of [root, leaf]) {
        const { verifier } = await resolve([base64(trusted)])
        expect(verifier.clientIdPrefix).toBe(clientIdPrefix)
      }
      await expect(resolve([base64(await unrelatedRoot())])).rejects.toThrow()
    })
  })

  test('a signature the KMS returns as a pooled Node Buffer still yields a certificate that validates', async () => {
    const sign = agent.kms.sign.bind(agent.kms)
    vi.spyOn(agent.kms, 'sign').mockImplementation(async (options) => {
      const result = await sign(options)
      const pooled = Buffer.from(result.signature)
      expect(pooled.buffer.byteLength).toBeGreaterThan(pooled.length)
      return { ...result, signature: pooled }
    })

    const signer = await service.provision(tenantAgent, {})

    const root = await serviceRoot()
    await expect(
      agent.x509.validateCertificateChain({
        certificateChain: [signer.certificateBase64],
        trustedCertificates: [base64(root)],
      }),
    ).resolves.toHaveLength(2)
  })

  describe('loadSigningCertificate', () => {
    test('loads the default signer of a prefix with its KMS key bound', async () => {
      const signer = await service.provision(tenantAgent, { clientIdPrefix: 'x509_hash', makeDefault: true })

      const certificate = await service.loadSigningCertificate(tenantAgent, { clientIdPrefix: 'x509_hash' })

      expect(base64(certificate)).toBe(signer.certificateBase64)
      expect(certificate.publicJwk.keyId).toBe(signer.keyId)
    })

    test('refuses a signer of the other prefix named by certificateId', async () => {
      const signer = await service.provision(tenantAgent, { clientIdPrefix: 'x509_san_dns' })

      const load = service.loadSigningCertificate(tenantAgent, {
        clientIdPrefix: 'x509_hash',
        certificateId: signer.id,
      })

      await expect(load).rejects.toThrow(UnprocessableEntityException)
      await expect(load).rejects.toThrow(
        `X.509 signer '${signer.id}' is an x509_san_dns signer, but the request asks for clientIdPrefix 'x509_hash'`,
      )
    })

    test.each([
      ['named by certificateId', true],
      ['as the default of its prefix', false],
    ])('refuses an expired certificate %s', async (_label, byId) => {
      const signer = await service.provision(tenantAgent, {
        clientIdPrefix: 'x509_hash',
        makeDefault: true,
        validityDays: 1,
      })
      const options = { clientIdPrefix: 'x509_hash' as const, certificateId: byId ? signer.id : undefined }
      await expect(service.loadSigningCertificate(tenantAgent, options)).resolves.toBeDefined()

      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * MS_PER_DAY })

      const load = service.loadSigningCertificate(tenantAgent, options)
      await expect(load).rejects.toThrow(UnprocessableEntityException)
      await expect(load).rejects.toThrow(`The certificate of X.509 signer '${signer.id}' expired on`)
    })
  })

  test('rotation reissues under the same root with the same prefix, retires the old key, and creates no DID', async () => {
    const old = await service.provision(tenantAgent, { clientIdPrefix: 'x509_san_dns', makeDefault: true })

    const rotated = await service.rotate(tenantAgent, old.id)

    expect(rotated).toMatchObject({ clientIdPrefix: 'x509_san_dns', isDefault: true })
    expect(rotated.id).not.toBe(old.id)
    expect(rotated.fingerprint).not.toBe(old.fingerprint)
    const leaf = X509Certificate.fromEncodedCertificate(rotated.certificateBase64)
    expect(leaf.issuer).toBe((await serviceRoot()).subject)
    expect(leaf.sanDnsNames).toEqual(['verifier.example.com'])

    await expect(service.get(tenantAgent, old.id)).rejects.toThrow(NotFoundException)
    await expect(tenantAgent.kms.getPublicKey({ keyId: old.keyId })).rejects.toThrow(Kms.KeyManagementKeyNotFoundError)
    await expect(tenantAgent.kms.getPublicKey({ keyId: rotated.keyId })).resolves.toBeDefined()
    expect(await tenantAgent.dids.getCreatedDids()).toEqual([])
  })

  describe('a managed certificate', () => {
    const spec = {
      recordType: 'test-managed-certificate',
      commonName: 'Test Managed Certificate',
      sanUri: 'https://issuer.example/oid4vci/issuer-1',
    }
    let managedCertificateService: ManagedCertificateService

    beforeAll(() => {
      managedCertificateService = new ManagedCertificateService(service, createMock<Logger>())
    })

    test('has a chain without any self-signed certificate, issued and reloaded alike', async () => {
      const issued = await managedCertificateService.ensureCertificate(agent.context, spec)
      const reloaded = await managedCertificateService.ensureCertificate(agent.context, spec)

      for (const { chain, certificate } of [issued, reloaded]) {
        expect(chain.map(isSelfSigned)).toEqual([false])
        expect(chain[0]).toBe(certificate)
      }
      expect(base64(reloaded.certificate)).toBe(base64(issued.certificate))
    })

    test('comes with the service root apart from the chain, and the chain validates against it', async () => {
      const { chain, root } = await managedCertificateService.ensureCertificate(agent.context, spec)

      expect(isSelfSigned(root)).toBe(true)
      expect(base64(root)).toBe(base64(await serviceRoot()))
      expect(chain[0].issuer).toBe(root.subject)
      await expect(
        agent.x509.validateCertificateChain({
          certificateChain: chain.map(base64),
          trustedCertificates: [base64(root)],
        }),
      ).resolves.toHaveLength(2)
    })

    test('carries the URI SAN it was asked for', async () => {
      const { certificate } = await managedCertificateService.ensureCertificate(agent.context, spec)

      expect(certificate.sanUriNames).toEqual(['https://issuer.example/oid4vci/issuer-1'])
      expect(certificate.sanDnsNames).toEqual([])
    })

    test('has no extended key usage unless it is asked for one', async () => {
      const { certificate } = await managedCertificateService.ensureCertificate(agent.context, spec)

      expect(certificate.extendedKeyUsage).toEqual([])
    })

    test('carries the extended key usage it is asked for, an OID outside Credo enum as given', async () => {
      const { certificate, root } = await managedCertificateService.ensureCertificate(agent.context, {
        ...spec,
        recordType: 'test-list-signer',
        extendedKeyUsages: [TSL_SIGNING_OID as X509ExtendedKeyUsage],
      })

      expect(certificate.extendedKeyUsage).toEqual([TSL_SIGNING_OID])
      await expect(
        agent.x509.validateCertificateChain({
          certificateChain: [base64(certificate)],
          trustedCertificates: [base64(root)],
        }),
      ).resolves.toHaveLength(2)
    })

    test('a stored certificate without a usage the spec asks for is replaced in its record, extra content kept', async () => {
      const recordType = 'test-replaced-signer'
      const stored = await managedCertificateService.ensureCertificate(agent.context, { ...spec, recordType })
      stored.record.content = { ...stored.record.content, counter: 41 }
      await agent.genericRecords.update(stored.record)

      const withUsage = { ...spec, recordType, extendedKeyUsages: [TSL_SIGNING_OID as X509ExtendedKeyUsage] }
      const replaced = await managedCertificateService.ensureCertificate(agent.context, withUsage)

      expect(replaced.certificate.extendedKeyUsage).toEqual([TSL_SIGNING_OID])
      expect(replaced.keyId).not.toBe(stored.keyId)
      expect(replaced.record.id).toBe(stored.record.id)
      expect(replaced.record.content).toMatchObject({ counter: 41 })
      expect(await agent.genericRecords.findAllByQuery({ recordType })).toHaveLength(1)
      // and kept from then on
      const again = await managedCertificateService.ensureCertificate(agent.context, withUsage)
      expect(again.keyId).toBe(replaced.keyId)
    })
  })

  test('concurrent first certificates of a new service create one root, which every one of them chains to', async () => {
    const fresh = await startInMemoryAgent()
    try {
      const freshService = new X509SignerService(fresh)
      const subjectPublicKey = async () =>
        Kms.PublicJwk.fromPublicJwk((await fresh.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })).publicJwk)

      const issued = await Promise.all(
        [1, 2, 3].map(async (n) =>
          freshService.issueServiceRootSignedCertificate({
            subjectPublicKey: await subjectPublicKey(),
            commonName: `Leaf ${n}`,
          }),
        ),
      )

      expect(await fresh.genericRecords.findAllByQuery({ recordType: 'x509-service-root-ca' })).toHaveLength(1)
      const root = (await freshService.getServiceRootCertificate())?.certificateBase64
      expect(new Set(issued.map(({ rootCertificateBase64 }) => rootCertificateBase64))).toEqual(new Set([root]))
    } finally {
      await fresh.shutdown()
    }
  })

  test('the service root may sign certificates and CRLs', async () => {
    await service.provision(tenantAgent, {})
    const root = await serviceRoot()

    expect(root.isCertificateAuthority).toBe(true)
    expect(root.keyUsage).toEqual([X509KeyUsage.KeyCertSign, X509KeyUsage.CrlSign])
  })
})
