import { Kms } from '@credo-ts/core'
import { parseCertificate } from '@owf/x509'

import { Agent } from 'common/agent'

import { startInMemoryAgent } from '../../__tests__/in-memory-agent'
import { ID_ETSI_QCT_PID_OID, ID_PE_QC_STATEMENTS_OID, MDL_DOCUMENT_SIGNER_EKU_OID } from '../certificate-profiles'
import { BuildEuDscParams, buildEuDsc, buildEuIaca, encodeQcTypeStatement } from '../eu-certificate-builder'
import { assessEuSigningCertificate } from '../eu-certificate-profile-assessment'

/**
 * The executable TS 119 412-6 checklist: a DSC built by the EU builder passes it, and each single
 * deviation the reference wallet would reject is reported by name.
 */
const POLICY_OID = '1.3.6.1.4.1.99999.2'
const AIA_URL = 'https://heka.example/mdoc-issuers/certificates/abc'
const notBefore = new Date('2026-01-01T00:00:00Z')
const notAfter = new Date('2027-01-01T00:00:00Z')
const at = new Date('2026-06-01T00:00:00Z')

const legalPersonDn = (commonName: string) => ({
  countryName: 'DE',
  organizationName: 'Heka',
  organizationIdentifier: 'VATDE-0123456789',
  commonName,
})

/** The DER with the first octet of its serial number made negative; its signature no longer verifies. */
const withNegativeSerialNumber = (base64: string): Uint8Array => {
  const der = Buffer.from(base64, 'base64')
  const serial = Buffer.from(parseCertificate(base64).serialNumber, 'hex')
  const integer = Buffer.concat([Buffer.from([0x02, serial.length]), serial])
  const negative = Uint8Array.from(der)
  negative[der.indexOf(integer) + 2] |= 0x80
  return negative
}

describe('assessEuSigningCertificate', () => {
  let agent: Agent
  let issuer: { certificate: string; keyId: string }

  beforeAll(async () => {
    agent = await startInMemoryAgent()
    const key = await agent.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const iaca = await buildEuIaca(agent.context, {
      authorityKey: Kms.PublicJwk.fromPublicJwk(key.publicJwk),
      keyId: key.keyId,
      dn: legalPersonDn('Heka PID IACA'),
      notBefore,
      notAfter: new Date('2031-01-01T00:00:00Z'),
    })
    issuer = { certificate: iaca.toString('base64'), keyId: key.keyId }
  })

  afterAll(async () => {
    await agent.shutdown()
  })

  /** A CA-issued DSC (base64 DER) with the given overrides (defaults = the conformant PID DSC). */
  async function dsc(overrides: Partial<BuildEuDscParams> = {}): Promise<string> {
    const key = await agent.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const certificate = await buildEuDsc(agent.context, {
      issuerCertificate: issuer.certificate,
      issuerKeyId: issuer.keyId,
      subjectPublicKey: Kms.PublicJwk.fromPublicJwk(key.publicJwk),
      subjectKeyId: key.keyId,
      subjectDn: legalPersonDn('Heka PID DSC'),
      notBefore,
      notAfter,
      certificatePolicyOids: [POLICY_OID],
      qcTypes: [ID_ETSI_QCT_PID_OID],
      authorityInfoAccessCaIssuers: AIA_URL,
      ...overrides,
    })
    return certificate.toString('base64')
  }

  const violationsOf = (certificate: string | Uint8Array, requiredQcType?: string) =>
    assessEuSigningCertificate(certificate, { at, requiredQcType }).violations

  test('the EU builder output meets every PID Provider requirement', async () => {
    const certificate = await dsc()
    expect(assessEuSigningCertificate(certificate, { at, requiredQcType: ID_ETSI_QCT_PID_OID })).toEqual({
      met: true,
      violations: [],
    })
  })

  test('reads the certificate as base64, as PEM and as DER bytes, also from a view into a larger buffer', async () => {
    const certificate = await dsc({ certificatePolicyOids: undefined })
    const pem = `-----BEGIN CERTIFICATE-----\n${certificate}\n-----END CERTIFICATE-----`
    const der = Buffer.from(certificate, 'base64')
    // Memory that starts with another certificate, as a pooled Node Buffer's can
    const other = Buffer.from(issuer.certificate, 'base64')
    const shared = Buffer.alloc(other.length + der.length)
    other.copy(shared)
    der.copy(shared, other.length)
    const view = shared.subarray(other.length)

    const expected = [expect.stringContaining('certificatePolicies extension is missing')]
    expect(violationsOf(certificate)).toEqual(expected)
    expect(violationsOf(pem)).toEqual(expected)
    expect(violationsOf(der)).toEqual(expected)
    expect(violationsOf(view)).toEqual(expected)
  })

  test('an EAA certificate (no QcType) is conformant when no QcType is required', async () => {
    const certificate = await dsc({ qcTypes: undefined })
    expect(violationsOf(certificate)).toEqual([])
    expect(violationsOf(certificate, ID_ETSI_QCT_PID_OID)).toEqual([
      expect.stringContaining('QcType 0.4.0.194126.1.1 is missing (PID-4.5-01)'),
    ])
  })

  test('reports a missing certificatePolicies extension', async () => {
    const certificate = await dsc({ certificatePolicyOids: undefined })
    expect(violationsOf(certificate, ID_ETSI_QCT_PID_OID)).toEqual([
      expect.stringContaining('certificatePolicies extension is missing'),
    ])
  })

  test('reports a CA-issued certificate without an http(s) AIA caIssuers location', async () => {
    const missing = await dsc({ qcTypes: undefined, authorityInfoAccessCaIssuers: undefined })
    expect(violationsOf(missing)).toEqual([expect.stringContaining('authorityInformationAccess extension is missing')])

    const ldap = await dsc({ qcTypes: undefined, authorityInfoAccessCaIssuers: 'ldap://directory.example/ca' })
    expect(violationsOf(ldap)).toEqual([expect.stringContaining('http or https scheme (PID-4.4.3-03)')])
  })

  test('reports a critical extension other than keyUsage / basicConstraints (PID-4.1-02)', async () => {
    const certificate = await dsc({
      qcTypes: undefined,
      extendedKeyUsage: { oids: [MDL_DOCUMENT_SIGNER_EKU_OID], critical: true },
    })
    expect(violationsOf(certificate)).toEqual([expect.stringContaining('2.5.29.37 must not be critical')])
  })

  test('reports a legal-person subject without organizationIdentifier', async () => {
    const certificate = await dsc({
      subjectDn: { countryName: 'DE', organizationName: 'Heka', commonName: 'Heka PID DSC' },
    })
    expect(violationsOf(certificate)).toEqual([
      expect.stringContaining('subject: organizationIdentifier (2.5.4.97) is missing'),
    ])
  })

  test('reports a certificate outside its validity window and a non-positive serial', async () => {
    const expired = await dsc({ notAfter: new Date('2026-02-01T00:00:00Z') })
    expect(violationsOf(expired)).toEqual([expect.stringContaining('not valid at')])

    const negative = withNegativeSerialNumber(await dsc())
    expect(violationsOf(negative)).toEqual([expect.stringContaining('serialNumber must be a positive integer')])
  })

  test('a CA certificate is not an end-entity sign/seal certificate', () => {
    const violations = violationsOf(issuer.certificate)
    expect(violations).toEqual(
      expect.arrayContaining([
        expect.stringContaining('marks the certificate as a CA'),
        expect.stringContaining('does not contain digitalSignature'),
      ]),
    )
  })

  test('qcStatements round-trips through the encoder (DER SEQUENCE OF QCStatement)', async () => {
    const der = encodeQcTypeStatement([ID_ETSI_QCT_PID_OID])
    const certificate = await dsc()
    const extension = parseCertificate(certificate).extensions.find(({ oid }) => oid === ID_PE_QC_STATEMENTS_OID)
    expect(extension?.critical).toBe(false)
    expect(Buffer.from(extension!.value).equals(Buffer.from(der))).toBe(true)
  })
})
