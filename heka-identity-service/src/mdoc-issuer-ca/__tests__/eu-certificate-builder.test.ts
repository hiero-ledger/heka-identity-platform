import { createHash } from 'node:crypto'

import { Kms, Mdoc, X509Certificate } from '@credo-ts/core'
import { parseCertificate } from '@owf/x509'

import { Agent } from 'common/agent'

import { startInMemoryAgent } from '../../__tests__/in-memory-agent'
import {
  ID_ETSI_QCT_PID_OID,
  ID_PE_QC_STATEMENTS_OID,
  MDL_DOCUMENT_SIGNER_EKU_OID,
  ORGANIZATION_IDENTIFIER_OID,
} from '../certificate-profiles'
import {
  BuildEuDscParams,
  buildEuDsc,
  buildEuIaca,
  encodeQcTypeStatement,
  randomPositiveSerialNumberHex,
} from '../eu-certificate-builder'

// Clearly-fake test OIDs, not the normative values in certificate-profiles.ts.
const TEST_EKU_OID = '1.3.6.1.4.1.99999.1'
const TEST_POLICY_OID = '1.3.6.1.4.1.99999.2'
const ORG_ID = 'VATDE-0123456789'
const AIA_URL = 'https://heka.example/mdoc-issuers/certificates/abc'
const MS_PER_DAY = 24 * 60 * 60 * 1000

const BASIC_CONSTRAINTS_OID = '2.5.29.19'
const KEY_USAGE_OID = '2.5.29.15'
const EXTENDED_KEY_USAGE_OID = '2.5.29.37'

const dn = { countryName: 'DE', organizationName: 'Heka', organizationIdentifier: ORG_ID }
const base64 = (certificate: X509Certificate) => certificate.toString('base64')
const parse = (certificate: X509Certificate) => parseCertificate(base64(certificate))
const criticalExtensions = (certificate: X509Certificate) =>
  parse(certificate)
    .extensions.filter((extension) => extension.critical)
    .map((extension) => extension.oid)

/** RFC 5280 §4.2.1.2 method 1: SHA-1 over the EC point `0x04 || X || Y`. */
const sha1KeyIdentifier = (publicJwk: Kms.PublicJwk) => {
  const { x, y } = publicJwk.toJson() as { x: string; y: string }
  const point = Buffer.concat([Buffer.from([0x04]), Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')])
  return createHash('sha1').update(point).digest('hex')
}

/**
 * The EU/EUDI certificates as the builder creates them, with real keys in an in-memory Askar store: the IACA key signs
 * through the KMS, the certificates are read back with `@owf/x509`, and Credo validates the chain and an mdoc signed
 * with the DSC.
 */
describe('eu-certificate-builder', () => {
  let agent: Agent

  const createKey = async () => {
    const key = await agent.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    return { keyId: key.keyId, publicJwk: Kms.PublicJwk.fromPublicJwk(key.publicJwk) }
  }
  const validity = () => ({
    notBefore: new Date(Date.now() - 60_000),
    notAfter: new Date(Date.now() + 365 * MS_PER_DAY),
  })

  const iaca = async (commonName = 'Heka PID IACA') => {
    const key = await createKey()
    const certificate = await buildEuIaca(agent.context, {
      authorityKey: key.publicJwk,
      keyId: key.keyId,
      dn: { ...dn, commonName },
      ...validity(),
    })
    return { key, certificate }
  }

  const dsc = async (issuer: Awaited<ReturnType<typeof iaca>>, overrides: Partial<BuildEuDscParams> = {}) => {
    const key = await createKey()
    const certificate = await buildEuDsc(agent.context, {
      issuerCertificate: base64(issuer.certificate),
      issuerKeyId: issuer.key.keyId,
      subjectPublicKey: key.publicJwk,
      subjectKeyId: key.keyId,
      subjectDn: { ...dn, commonName: 'Heka PID DSC' },
      ...validity(),
      ...overrides,
    })
    return { key, certificate }
  }

  beforeAll(async () => {
    agent = await startInMemoryAgent()
  })

  afterAll(async () => {
    await agent.shutdown()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  test('randomPositiveSerialNumberHex yields 20-byte serials with a positive, non-zero leading octet', () => {
    for (let i = 0; i < 200; i++) {
      const hex = randomPositiveSerialNumberHex()
      expect(hex).toHaveLength(40)
      const leading = parseInt(hex.slice(0, 2), 16)
      expect(leading).toBeGreaterThan(0)
      expect(leading).toBeLessThan(0x80)
    }
  })

  test('the IACA is a self-signed CA with path length 0, an EN 319 412 DN and a SHA-1 subject key identifier', async () => {
    const { key, certificate } = await iaca()
    const parsed = parse(certificate)

    expect(parsed.subject.attributes.map(({ type, value }) => [type, value])).toEqual([
      ['2.5.4.6', 'DE'],
      ['2.5.4.10', 'Heka'],
      [ORGANIZATION_IDENTIFIER_OID, ORG_ID],
      ['2.5.4.3', 'Heka PID IACA'],
    ])
    expect(parsed.issuer.rfc4514).toBe(parsed.subject.rfc4514)
    expect(parsed.basicConstraints).toEqual({ cA: true, pathLenConstraint: 0 })
    expect([...(parsed.keyUsage ?? [])].sort()).toEqual(['crlSign', 'keyCertSign'])
    expect(criticalExtensions(certificate).sort()).toEqual([BASIC_CONSTRAINTS_OID, KEY_USAGE_OID].sort())
    expect(parsed.subjectKeyIdentifier).toBe(sha1KeyIdentifier(key.publicJwk))
    // @owf/x509 gives a self-signed certificate an authority key identifier as well
    expect(parsed.authorityKeyIdentifier).toBe(parsed.subjectKeyIdentifier)
    expect(parsed.crlDistributionPoints).toEqual([])
    expect(parsed.serialNumber).toHaveLength(40)
    expect(parseInt(parsed.serialNumber.slice(0, 2), 16)).toBeLessThan(0x80)
    // the KMS key stays bound, so the IACA can sign its DSCs
    expect(certificate.keyId).toBe(key.keyId)
  })

  test('a PID DSC: digitalSignature, policies, the PID QcType without QcCompliance, AIA, no EKU, and no CRL', async () => {
    const issuer = await iaca()
    const { key, certificate } = await dsc(issuer, {
      certificatePolicyOids: [TEST_POLICY_OID],
      qcTypes: [ID_ETSI_QCT_PID_OID],
      authorityInfoAccessCaIssuers: AIA_URL,
    })
    const parsed = parse(certificate)
    const issuerParsed = parse(issuer.certificate)

    expect(parsed.subject.organizationIdentifier).toBe(ORG_ID)
    expect(parsed.subject.commonName).toBe('Heka PID DSC')
    expect(parsed.issuer.rfc4514).toBe(issuerParsed.subject.rfc4514)
    expect(parsed.authorityKeyIdentifier).toBe(issuerParsed.subjectKeyIdentifier)
    expect(parsed.subjectKeyIdentifier).toBe(sha1KeyIdentifier(key.publicJwk))
    expect(parsed.keyUsage).toEqual(['digitalSignature'])
    expect(parsed.basicConstraints).toEqual({ cA: false })
    expect(parsed.extendedKeyUsage).toBeUndefined()
    expect(parsed.policies.map((policy) => policy.oid)).toEqual([TEST_POLICY_OID])
    expect(parsed.caIssuersUrls).toEqual([AIA_URL])
    expect(parsed.crlDistributionPoints).toEqual([])
    expect(parsed.qcStatements).toMatchObject({ qcTypes: [ID_ETSI_QCT_PID_OID], qcCompliance: false })
    const qcStatements = parsed.extensions.find((extension) => extension.oid === ID_PE_QC_STATEMENTS_OID)
    expect(Buffer.from(qcStatements!.value).equals(Buffer.from(encodeQcTypeStatement([ID_ETSI_QCT_PID_OID])))).toBe(
      true,
    )
    // TS 119 412-6 PID-4.1-02: only basicConstraints (always written by @owf/x509, cA false) and keyUsage are critical
    expect(criticalExtensions(certificate).sort()).toEqual([BASIC_CONSTRAINTS_OID, KEY_USAGE_OID].sort())
    expect(certificate.keyId).toBe(key.keyId)
  })

  test('the EKU keeps the criticality the profile gives it; without one, the DSC has none', async () => {
    const issuer = await iaca()

    const mdl = await dsc(issuer, { extendedKeyUsage: { oids: [MDL_DOCUMENT_SIGNER_EKU_OID], critical: true } })
    expect(parse(mdl.certificate).extendedKeyUsage).toEqual([MDL_DOCUMENT_SIGNER_EKU_OID])
    expect(criticalExtensions(mdl.certificate)).toContain(EXTENDED_KEY_USAGE_OID)

    const nonCritical = await dsc(issuer, { extendedKeyUsage: { oids: [TEST_EKU_OID], critical: false } })
    expect(parse(nonCritical.certificate).extendedKeyUsage).toEqual([TEST_EKU_OID])
    expect(criticalExtensions(nonCritical.certificate)).not.toContain(EXTENDED_KEY_USAGE_OID)

    const bare = parse((await dsc(issuer)).certificate)
    expect(bare.extensions.map((extension) => extension.oid).sort()).toEqual(
      [BASIC_CONSTRAINTS_OID, KEY_USAGE_OID, '2.5.29.14', '2.5.29.35'].sort(),
    )
  })

  test('Credo validates [DSC] against its IACA, and an mdoc signed with the DSC verifies only with that IACA', async () => {
    const issuer = await iaca()
    const unrelated = await iaca('Unrelated IACA')
    const { certificate } = await dsc(issuer, {
      extendedKeyUsage: { oids: [MDL_DOCUMENT_SIGNER_EKU_OID], critical: true },
      certificatePolicyOids: [TEST_POLICY_OID],
      authorityInfoAccessCaIssuers: AIA_URL,
    })

    await expect(
      agent.x509.validateCertificateChain({
        certificateChain: [base64(certificate)],
        trustedCertificates: [base64(issuer.certificate)],
      }),
    ).resolves.toHaveLength(2)
    await expect(
      agent.x509.validateCertificateChain({
        certificateChain: [base64(certificate)],
        trustedCertificates: [base64(unrelated.certificate)],
      }),
    ).rejects.toThrow('No trusted certificate was found')

    const holderKey = await createKey()
    const signed = await agent.mdoc.sign({
      docType: 'org.iso.18013.5.1.mDL',
      validityInfo: { validUntil: new Date(Date.now() + MS_PER_DAY) },
      namespaces: { 'org.iso.18013.5.1': { family_name: 'Lovelace', given_name: 'Ada' } },
      issuerCertificate: certificate,
      holderKey: holderKey.publicJwk,
    })
    const mdoc = Mdoc.fromBase64Url(signed.base64Url)

    await expect(agent.mdoc.verify(mdoc, { trustedCertificates: [base64(issuer.certificate)] })).resolves.toEqual({
      isValid: true,
    })
    await expect(
      agent.mdoc.verify(mdoc, { trustedCertificates: [base64(unrelated.certificate)] }),
    ).resolves.toMatchObject({ isValid: false })
  })

  test('a signature the KMS returns as a pooled Node Buffer still yields a DSC that validates', async () => {
    const issuer = await iaca()
    const sign = agent.kms.sign.bind(agent.kms)
    vi.spyOn(agent.kms, 'sign').mockImplementation(async (options) => {
      const result = await sign(options)
      const pooled = Buffer.from(result.signature)
      expect(pooled.buffer.byteLength).toBeGreaterThan(pooled.length)
      return { ...result, signature: pooled }
    })

    const { certificate } = await dsc(issuer)

    expect(agent.kms.sign).toHaveBeenCalled()
    await expect(
      agent.x509.validateCertificateChain({
        certificateChain: [base64(certificate)],
        trustedCertificates: [base64(issuer.certificate)],
      }),
    ).resolves.toHaveLength(2)
  })
})
