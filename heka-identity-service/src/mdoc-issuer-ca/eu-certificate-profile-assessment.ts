/**
 * Executable conformance check of an EU sign/seal (document-signer) certificate against ETSI
 * TS 119 412-6 V1.1.1 clause 4 (PID Provider) / clause 6 (EAA Provider), modelled on the EU reference
 * wallet's `pidSigningCertificateProfile` (`eudi-lib-kmp-etsi-1196x2`): the same constraints, evaluated
 * on the certificate as `@owf/x509` parses it, returning every violation instead of throwing. Used by the tests and
 * available for operators to assess a DSC before it is trusted.
 *
 * Only for certificates Heka created: `@owf/x509` refuses a whole certificate whose QC statements it cannot decode,
 * which some certificates of the EU trusted lists have.
 */
import type { DistinguishedName } from '@owf/x509'

import { KEY_ALGORITHMS, parseCertificate, QC_TYPES } from '@owf/x509'

import { toPlainBytes } from 'x509-signing/plain-bytes'

export interface CertificateAssessmentOptions {
  /** QcType the certificate must carry (`ID_ETSI_QCT_PID_OID` for a PID Provider certificate). Omit for EAA. */
  requiredQcType?: string
  /** Instant the certificate must be valid at. Default: now. */
  at?: Date
}

export interface CertificateAssessment {
  met: boolean
  violations: string[]
}

const BASIC_CONSTRAINTS_OID = '2.5.29.19'
const KEY_USAGE_OID = '2.5.29.15'
const AUTHORITY_INFO_ACCESS_OID = '1.3.6.1.5.5.7.1.1'
const QC_TYPE_OIDS = new Map<string, string>(Object.entries(QC_TYPES))

/** EN 319 412-3 §4.2.1 legal person (has O) or EN 319 412-2 §4.2.4 natural person subject / issuer rules. */
function assessDistinguishedName(label: string, name: DistinguishedName, violations: string[]): void {
  if (!name.countryName) violations.push(`${label}: countryName (C) is missing`)
  if (!name.commonName) violations.push(`${label}: commonName (CN) is missing`)
  const isLegalPerson = name.organizationName !== undefined
  if (isLegalPerson) {
    if (!name.organizationIdentifier) {
      violations.push(`${label}: organizationIdentifier (2.5.4.97) is missing for a legal person (EN 319 412-3 §4.2.1)`)
    }
  } else if (!name.givenName && !name.surname && !name.pseudonym) {
    violations.push(`${label}: givenName / surname / pseudonym is missing for a natural person (EN 319 412-2 §4.2.4)`)
  }
}

/** Bit length of an RSA modulus given as the base64url `n` of a JWK. */
function rsaModulusBits(n: string | undefined): number {
  const modulus = Buffer.from(n ?? '', 'base64url')
  const leadingZeros = modulus.findIndex((byte) => byte !== 0)
  return leadingZeros < 0 ? 0 : (modulus.length - leadingZeros) * 8
}

/**
 * Assess a DSC (base64 or PEM, or DER bytes) against TS 119 412-6 clause 4 / 6. Every requirement is checked; the
 * result lists all violations so a non-conformant certificate can be fixed in one pass.
 */
export function assessEuSigningCertificate(
  input: string | Uint8Array,
  options: CertificateAssessmentOptions = {},
): CertificateAssessment {
  const certificate = parseCertificate(typeof input === 'string' ? input : toPlainBytes(input))
  const violations: string[] = []
  const at = options.at ?? new Date()
  const extension = (oid: string) => certificate.extensions.find((candidate) => candidate.oid === oid)

  // X.509 v3 (extensions require it)
  if (certificate.version !== 3) violations.push(`version must be 3, got ${certificate.version}`)

  // End entity: no CA basicConstraints
  if (certificate.basicConstraints?.cA) {
    violations.push('basicConstraints marks the certificate as a CA (expected an end entity)')
  }

  // Key usage: present, digitalSignature (EN 319 412-2 Type A; C also allowed), critical
  if (!certificate.keyUsage) {
    violations.push('keyUsage extension is missing (PID-4.4.1-01)')
  } else {
    if (!certificate.keyUsage.includes('digitalSignature')) {
      violations.push('keyUsage does not contain digitalSignature (PID-4.4.1-01)')
    }
    if (!extension(KEY_USAGE_OID)?.critical) violations.push('keyUsage must be critical')
  }

  // Criticality: only basicConstraints / keyUsage may be critical (PID-4.1-02)
  for (const { oid, critical } of certificate.extensions) {
    const mayBeCritical = oid === BASIC_CONSTRAINTS_OID || oid === KEY_USAGE_OID
    if (!mayBeCritical && critical) {
      violations.push(`extension ${oid} must not be critical (PID-4.1-02)`)
    }
  }

  // Validity at the assessment instant
  if (certificate.notBefore > at || certificate.notAfter < at) {
    violations.push(`certificate is not valid at ${at.toISOString()}`)
  }

  // certificatePolicies present (EN 319 412-2 §4.3.3 via PID-4.1-01)
  if (certificate.policies.length === 0) {
    violations.push('certificatePolicies extension is missing or empty (EN 319 412-2 §4.3.3)')
  }

  // AIA caIssuers over http(s) for CA-issued certificates (PID-4.4.3-01..03)
  const selfSigned = certificate.subject.rfc4514 === certificate.issuer.rfc4514
  if (!selfSigned) {
    const caIssuers = certificate.caIssuersUrls
    if (!extension(AUTHORITY_INFO_ACCESS_OID)) {
      violations.push('authorityInformationAccess extension is missing on a CA-issued certificate (PID-4.4.3-01)')
    } else if (caIssuers.length === 0) {
      violations.push('authorityInformationAccess has no id-ad-caIssuers access location (PID-4.4.3-02)')
    } else if (!caIssuers.some((location) => /^https?:\/\//i.test(location))) {
      violations.push('no id-ad-caIssuers access location uses the http or https scheme (PID-4.4.3-03)')
    }
  }

  // Positive serial number (RFC 5280 §4.1.2.2)
  const serial = certificate.serialNumber
  const leadingByte = parseInt(serial.slice(0, 2), 16)
  if (!serial || /^0+$/.test(serial) || Number.isNaN(leadingByte) || leadingByte >= 0x80) {
    violations.push(`serialNumber must be a positive integer, got 0x${serial}`)
  }

  // Public key algorithm (TS 119 312 as applied by the reference profile: EC P-256 or RSA ≥ 2048)
  const { publicKey } = certificate
  const ecOk = publicKey.algorithm === KEY_ALGORITHMS.ecPublicKey && publicKey.namedCurve === KEY_ALGORITHMS['P-256']
  const rsaOk = publicKey.algorithm === KEY_ALGORITHMS.rsaEncryption && rsaModulusBits(publicKey.jwk?.n) >= 2048
  if (!ecOk && !rsaOk) {
    violations.push(
      `public key must be EC P-256 or RSA ≥ 2048, got ${JSON.stringify({ algorithm: publicKey.algorithm, namedCurve: publicKey.namedCurve })}`,
    )
  }

  // Issuer / subject names (PID-4.2-01, PID-4.3-01/02)
  assessDistinguishedName('subject', certificate.subject, violations)
  assessDistinguishedName('issuer', certificate.issuer, violations)

  // Subject Key Identifier (PID-4.4.2-01)
  if (!certificate.subjectKeyIdentifier) {
    violations.push('subjectKeyIdentifier extension is missing (PID-4.4.2-01)')
  }

  // QcType (PID-4.5-01); the package names the QcTypes it knows, the others it returns as OIDs
  if (options.requiredQcType) {
    const qcTypes = (certificate.qcStatements?.qcTypes ?? []).map((qcType) => QC_TYPE_OIDS.get(qcType) ?? qcType)
    if (!qcTypes.includes(options.requiredQcType)) {
      violations.push(
        `qcStatements QcType ${options.requiredQcType} is missing (PID-4.5-01); found [${qcTypes.join(', ')}]`,
      )
    }
  }

  return { met: violations.length === 0, violations }
}
