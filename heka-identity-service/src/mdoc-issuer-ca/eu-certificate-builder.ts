/**
 * EU/EUDI certificate builder: the IACA and the document signer certificates (DSCs) of the EU profiles, created with
 * `@owf/x509`.
 *
 * Credo's `X509Api.createCertificate` cannot emit the EU/ETSI profile bits (EN 319 412-1 `organizationIdentifier` in
 * the DN, `certificatePolicies`, the AIA `caIssuers` location, `qcStatements`), so the EU profiles don't use it.
 * Signing still goes through the tenant's KMS: the package hands the to-be-signed bytes to a callback, and the IACA
 * key never leaves the tenant store.
 */
import type { AgentContext } from '@credo-ts/core'
import type { KeyIdentifierHasher, NameAttributeInput, TbsSigner, X509Extension } from '@owf/x509'

import { randomBytes } from 'node:crypto'

import { Hasher, Kms, X509Certificate } from '@credo-ts/core'
import { createCertificate } from '@owf/x509'
import { AsnArray, AsnConvert, AsnProp, AsnPropTypes, AsnType, AsnTypeTypes } from '@peculiar/asn1-schema'

import { toPlainBytes } from 'x509-signing/plain-bytes'

import { ID_ETSI_QCS_QC_TYPE_OID, ID_PE_QC_STATEMENTS_OID } from './certificate-profiles'

/** RFC 5280 §4.2.1.12 `extKeyUsage` extension. */
const EXTENDED_KEY_USAGE_OID = '2.5.29.37'

/** `SEQUENCE OF OBJECT IDENTIFIER`: the RFC 5280 `ExtKeyUsageSyntax` and the EN 319 412-5 `QcType`. */
@AsnType({ type: AsnTypeTypes.Sequence, itemType: AsnPropTypes.ObjectIdentifier })
class ObjectIdentifierSequence extends AsnArray<string> {
  public constructor(items?: string[]) {
    super(items)
    Object.setPrototypeOf(this, ObjectIdentifierSequence.prototype)
  }
}

// --- qcStatements (RFC 3739 §3.2.6 / EN 319 412-5) ---------------------------------------------------
// Encoded here rather than through the `qcStatements` option of `@owf/x509`, which always adds the QcCompliance
// statement: a claim that the certificate is qualified, which a PID or EAA certificate of this CA is not.

/** `QCStatement ::= SEQUENCE { statementId OBJECT IDENTIFIER, statementInfo ANY DEFINED BY statementId OPTIONAL }` */
export class QcStatement {
  @AsnProp({ type: AsnPropTypes.ObjectIdentifier })
  public statementId = ''

  @AsnProp({ type: AsnPropTypes.Any, optional: true })
  public statementInfo?: ArrayBuffer

  public constructor(params: Partial<QcStatement> = {}) {
    Object.assign(this, params)
  }
}

/** `QCStatements ::= SEQUENCE OF QCStatement` */
@AsnType({ type: AsnTypeTypes.Sequence, itemType: QcStatement })
export class QcStatements extends AsnArray<QcStatement> {
  public constructor(items?: QcStatement[]) {
    super(items)
    Object.setPrototypeOf(this, QcStatements.prototype)
  }
}

/** DER of a `qcStatements` value carrying one `QcType` statement with the given type identifiers. */
export function encodeQcTypeStatement(qcTypes: readonly string[]): Uint8Array {
  const qcType = new QcStatement({
    statementId: ID_ETSI_QCS_QC_TYPE_OID,
    statementInfo: AsnConvert.serialize(new ObjectIdentifierSequence([...qcTypes])),
  })
  return new Uint8Array(AsnConvert.serialize(new QcStatements([qcType])))
}

/**
 * RFC 5280 §4.1.2.2: serial numbers are positive integers, unique per CA. 20 random bytes with the top
 * bit cleared (and a non-zero leading octet, so the DER INTEGER is minimal) — the EU reference wallet's
 * `eudi-lib-kmp-etsi-1196x2` profile check (`positiveSerialNumber`, mirrored in
 * `eu-certificate-profile-assessment.ts`) rejects anything else.
 */
export function randomPositiveSerialNumberHex(): string {
  const serial = randomBytes(20)
  serial[0] = serial[0] & 0x7f || 0x01
  return serial.toString('hex')
}

export interface DistinguishedNameParams {
  commonName: string
  countryName: string
  /** EN 319 412-1 `organizationName` (O). For the EU profile, the issuing authority's legal name. */
  organizationName?: string
  /** EN 319 412-1 `organizationIdentifier` (2.5.4.97), e.g. `VATDE-0123456789`, `NTRDE-…`. */
  organizationIdentifier?: string
}

/** A name in the EN 319 412 attribute order: C, O, organizationIdentifier, CN. Absent attributes are left out. */
function distinguishedName(params: DistinguishedNameParams): NameAttributeInput[] {
  return [
    ['countryName', params.countryName],
    ['organizationName', params.organizationName],
    ['organizationIdentifier', params.organizationIdentifier],
    ['commonName', params.commonName],
  ]
}

/**
 * Key identifiers by RFC 5280 §4.2.1.2 method 1, SHA-1 over the subject public key, the way Credo computes them for
 * the mDL profile, so both profiles identify keys alike. `@owf/x509` asks for SHA-256 and keeps the first 160 bits of
 * the digest it gets back, which for SHA-1 is the whole digest.
 */
const sha1KeyIdentifier: KeyIdentifierHasher = (data) => toPlainBytes(Hasher.hash(new Uint8Array(data), 'sha-1'))

/** Signs with an ES256 key of the tenant's KMS, which returns the raw r‖s signature `@owf/x509` expects by default. */
function kmsSigner(agentContext: AgentContext, keyId: string): TbsSigner {
  const kms = agentContext.resolve(Kms.KeyManagementApi)
  return async (tbsCertificate) => {
    const { signature } = await kms.sign({ keyId, algorithm: 'ES256', data: tbsCertificate })
    return toPlainBytes(signature)
  }
}

/** A Credo certificate of the DER, with the KMS key of its subject bound, which parsing does not restore. */
function withKeyId(der: Uint8Array, keyId: string): X509Certificate {
  const certificate = X509Certificate.fromRawCertificate(der)
  certificate.keyId = keyId
  return certificate
}

export interface BuildEuIacaParams {
  authorityKey: Kms.PublicJwk
  keyId: string
  dn: DistinguishedNameParams
  notBefore: Date
  notAfter: Date
}

/**
 * Build a self-signed EU/EUDI IACA (issuer CA) with an EN 319 412-1 DN, signed by its own key in the tenant KMS:
 * a CA with path length 0 that may sign certificates and CRLs, with a subject key identifier.
 */
export async function buildEuIaca(agentContext: AgentContext, params: BuildEuIacaParams): Promise<X509Certificate> {
  const { der } = await createCertificate({
    subject: distinguishedName(params.dn),
    subjectPublicKey: params.authorityKey.toJson(),
    serialNumber: randomPositiveSerialNumberHex(),
    notBefore: params.notBefore,
    notAfter: params.notAfter,
    signatureAlgorithm: 'ES256',
    basicConstraints: { cA: true, pathLenConstraint: 0 },
    keyUsage: ['keyCertSign', 'crlSign'],
    hasher: sha1KeyIdentifier,
    signer: kmsSigner(agentContext, params.keyId),
  })
  return withKeyId(der, params.keyId)
}

export interface BuildEuDscParams {
  /** The IACA, base64 DER: its subject becomes the DSC's issuer, its key identifier the authority key identifier. */
  issuerCertificate: string
  /** KMS key id of the IACA key, which signs the DSC. */
  issuerKeyId: string
  /** The freshly-minted DSC subject key. */
  subjectPublicKey: Kms.PublicJwk
  subjectKeyId: string
  subjectDn: DistinguishedNameParams
  notBefore: Date
  notAfter: Date
  /** Document-signer EKU. Omitted when undefined/empty (TS 119 412-6 defines none for PID / EAA certificates). */
  extendedKeyUsage?: { oids: readonly string[]; critical: boolean }
  /** `certificatePolicies` OID(s) (EN 319 412-2 §4.3.3). Omitted when undefined/empty. */
  certificatePolicyOids?: readonly string[]
  /** `qcStatements` QcType identifiers (TS 119 412-6 PID-4.5-01). Omitted when undefined/empty. */
  qcTypes?: readonly string[]
  /** AIA `id-ad-caIssuers` http(s) location of the issuing IACA (TS 119 412-6 PID-4.4.3). Omitted when undefined. */
  authorityInfoAccessCaIssuers?: string
}

/**
 * Build an EU/EUDI DSC (document signer) chaining to the IACA, signed by the IACA key in the tenant KMS: key usage
 * digitalSignature (critical), subject and authority key identifiers, and the optional EKU, certificatePolicies,
 * qcStatements and AIA. `@owf/x509` always writes basicConstraints, for an end entity `cA: false` and critical, which
 * TS 119 412-6 PID-4.1-02 allows.
 */
export async function buildEuDsc(agentContext: AgentContext, params: BuildEuDscParams): Promise<X509Certificate> {
  const extensions: X509Extension[] = []
  if (params.extendedKeyUsage && params.extendedKeyUsage.oids.length > 0) {
    // Not the package's `extendedKeyUsage` option, which is never critical: ISO 18013-5 marks the mdlDS usage critical
    extensions.push({
      oid: EXTENDED_KEY_USAGE_OID,
      critical: params.extendedKeyUsage.critical,
      value: new Uint8Array(AsnConvert.serialize(new ObjectIdentifierSequence([...params.extendedKeyUsage.oids]))),
    })
  }
  if (params.qcTypes && params.qcTypes.length > 0) {
    extensions.push({ oid: ID_PE_QC_STATEMENTS_OID, critical: false, value: encodeQcTypeStatement(params.qcTypes) })
  }

  const { der } = await createCertificate({
    subject: distinguishedName(params.subjectDn),
    subjectPublicKey: params.subjectPublicKey.toJson(),
    issuerCertificate: params.issuerCertificate,
    serialNumber: randomPositiveSerialNumberHex(),
    notBefore: params.notBefore,
    notAfter: params.notAfter,
    signatureAlgorithm: 'ES256',
    keyUsage: ['digitalSignature'],
    certificatePolicies: params.certificatePolicyOids?.map((oid) => ({ oid })),
    caIssuersUrls: params.authorityInfoAccessCaIssuers ? [params.authorityInfoAccessCaIssuers] : undefined,
    extensions,
    hasher: sha1KeyIdentifier,
    signer: kmsSigner(agentContext, params.issuerKeyId),
  })
  return withKeyId(der, params.subjectKeyId)
}
