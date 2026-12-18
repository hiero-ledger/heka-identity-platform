/**
 * mdoc issuer certificate profiles, "credential type × ecosystem": what the IACA / DSC certificates contain
 * (validity, EKU, DN, policies, qcStatements, AIA), apart from the shared IACA→DSC structure. The EU profiles follow
 * ETSI TS 119 412-6 V1.1.1 (clause 4 PID, clause 6 EAA) and are built by `eu-certificate-builder.ts`. No ETSI clause
 * caps the validity, so the ISO 18013-5 caps apply to every profile.
 */

/** Credential-type axis: an mDL vs a PID vs a (non-qualified) EAA. */
export type CredentialType = 'mdl' | 'pid' | 'eaa'
/** Ecosystem axis: US/AAMVA vs EU/EUDI trust infrastructure. */
export type Ecosystem = 'us' | 'eu'

/** ISO/IEC 18013-5 §B.1.1 `mdlDS` document-signer extendedKeyUsage. Mandatory on any mDL DSC. */
export const MDL_DOCUMENT_SIGNER_EKU_OID = '1.0.18013.5.1.2'

/** EN 319 412-1 `organizationIdentifier` attribute (subject/issuer RDN), e.g. `VATDE-…`, `NTRDE-…`. */
export const ORGANIZATION_IDENTIFIER_OID = '2.5.4.97'

/** RFC 3739 §3.2.6 / EN 319 412-5 `qcStatements` extension (id-pe-qcStatements). */
export const ID_PE_QC_STATEMENTS_OID = '1.3.6.1.5.5.7.1.3'

/** EN 319 412-5 §4.2.3 `QcType` statement (id-etsi-qcs-QcType, esi4-qcStatement-6). */
export const ID_ETSI_QCS_QC_TYPE_OID = '0.4.0.1862.1.6'

/** TS 119 412-6 Annex A `id-etsi-qct-pid` — QcType of a PID Provider sign/seal certificate (PID-4.5-01). */
export const ID_ETSI_QCT_PID_OID = '0.4.0.194126.1.1'

/** TS 119 412-6 Annex A `id-etsi-qct-wal` — QcType of a Wallet Provider sign/seal certificate (WAL-5.2-01). */
export const ID_ETSI_QCT_WAL_OID = '0.4.0.194126.1.2'

export interface ExtendedKeyUsageSpec {
  readonly oids: readonly string[]
  /** ISO 18013-5 marks `mdlDS` critical; ETSI profiles keep every non-mandated extension non-critical. */
  readonly critical: boolean
}

export interface CertificateProfile {
  /** Stable identifier, e.g. `'mdl-us'` | `'mdl-eu'` | `'eudi-pid'` | `'eudi-eaa'`. */
  readonly name: string
  readonly credentialType: CredentialType
  readonly ecosystem: Ecosystem
  /** Subject-CN label: `<authority> <label> IACA` / `<authority> <label> DSC`. */
  readonly credentialLabel: string
  readonly iacaValidityDays: number
  readonly dscValidityDays: number
  /** DSC extendedKeyUsage; undefined omits the extension. */
  readonly dscExtendedKeyUsage?: ExtendedKeyUsageSpec
  /**
   * EN 319 412-2 §4.3.3 / EN 319 412-3 §4.3.2: `certificatePolicies` shall be present on EU end-entity
   * certificates with a TSP-defined policy OID — supplied per deployment (`MDOC_ISSUER_CERTIFICATE_POLICY_OID`
   * or the provisioning option); provisioning fails without it when this is set.
   */
  readonly requiresCertificatePolicies: boolean
  /** QcType values of the DSC `qcStatements` (TS 119 412-6 PID-4.5-01). `undefined` omits the extension. */
  readonly dscQcTypes?: readonly string[]
  /**
   * TS 119 412-6 PID-4.4.3-01 / EN 319 412-2 §4.4.1: a CA-issued end-entity certificate carries an AIA
   * `caIssuers` location of its issuing CA certificate — the public IACA download route.
   */
  readonly requiresAuthorityInformationAccess: boolean
  /** Whether the IACA/DSC subject/issuer DN carries an EN 319 412-1 `organizationIdentifier` RDN. */
  readonly usesOrganizationIdentifier: boolean
}

export const DEFAULT_IACA_VALIDITY_DAYS = 365 * 5 // conservative default; the ISO 18013-5 / AAMVA cap is below
/** ISO 18013-5 maximum DSC lifetime; no ETSI cap (see header). An IACA lives at least this long. */
export const DSC_VALIDITY_DAYS = 457

/**
 * Validity of an issued mdoc. A verifier validates the DSC in the MSO `x5chain` at the time of presentation, so a DSC
 * signs mdocs only while it has at least this long left; earlier DSCs stay in the mdocs they signed.
 */
export const MDOC_VALIDITY_DAYS = 365

/** ISO 18013-5 Annex B / AAMVA: an IACA certificate is valid for at most 9 years (no ETSI cap, see header). */
export const IACA_MAX_VALIDITY_DAYS = 365 * 9

/** mDL × US/AAMVA — the default profile (ISO 18013-5 Annex B). */
export const MDL_US_PROFILE: CertificateProfile = {
  name: 'mdl-us',
  credentialType: 'mdl',
  ecosystem: 'us',
  credentialLabel: 'mDL',
  iacaValidityDays: DEFAULT_IACA_VALIDITY_DAYS,
  dscValidityDays: DSC_VALIDITY_DAYS,
  dscExtendedKeyUsage: { oids: [MDL_DOCUMENT_SIGNER_EKU_OID], critical: true },
  requiresCertificatePolicies: false,
  requiresAuthorityInformationAccess: false,
  usesOrganizationIdentifier: false,
}

/**
 * mDL × EU/EUDI. The ISO 18013-5 credential-type properties (`mdlDS` EKU, critical) with the EU
 * ecosystem properties (EN 319 412-3 legal-person DN, certificatePolicies, AIA). No QcType: an mDL is
 * not a PID; qualified (QEAA / PuB-EAA) mDL seals come from a QTSP, not from this CA.
 */
export const MDL_EU_PROFILE: CertificateProfile = {
  name: 'mdl-eu',
  credentialType: 'mdl',
  ecosystem: 'eu',
  credentialLabel: 'mDL',
  iacaValidityDays: DEFAULT_IACA_VALIDITY_DAYS,
  dscValidityDays: DSC_VALIDITY_DAYS,
  dscExtendedKeyUsage: { oids: [MDL_DOCUMENT_SIGNER_EKU_OID], critical: true },
  requiresCertificatePolicies: true,
  requiresAuthorityInformationAccess: true,
  usesOrganizationIdentifier: true,
}

/** PID × EU/EUDI — TS 119 412-6 clause 4. */
export const EUDI_PID_PROFILE: CertificateProfile = {
  name: 'eudi-pid',
  credentialType: 'pid',
  ecosystem: 'eu',
  credentialLabel: 'PID',
  iacaValidityDays: DEFAULT_IACA_VALIDITY_DAYS,
  dscValidityDays: DSC_VALIDITY_DAYS,
  dscExtendedKeyUsage: undefined, // TS 119 412-6 defines none for PID certificates
  requiresCertificatePolicies: true,
  dscQcTypes: [ID_ETSI_QCT_PID_OID],
  requiresAuthorityInformationAccess: true,
  usesOrganizationIdentifier: true,
}

/** (Non-qualified) EAA × EU/EUDI — TS 119 412-6 clause 6: EN 319 412-3 legal-person profile, no QcType. */
export const EUDI_EAA_PROFILE: CertificateProfile = {
  name: 'eudi-eaa',
  credentialType: 'eaa',
  ecosystem: 'eu',
  credentialLabel: 'EAA',
  iacaValidityDays: DEFAULT_IACA_VALIDITY_DAYS,
  dscValidityDays: DSC_VALIDITY_DAYS,
  dscExtendedKeyUsage: undefined,
  requiresCertificatePolicies: true,
  requiresAuthorityInformationAccess: true,
  usesOrganizationIdentifier: true,
}

/** Named presets accepted by provisioning / `MDOC_ISSUER_PROFILE`. */
export type ProfileName = 'mdl' | 'mdl-us' | 'mdl-eu' | 'eudi-pid' | 'eudi-eaa'

/** Selector accepted by provisioning: a named preset or the explicit two-axis pair. */
export type ProfileSelector =
  { readonly profile: ProfileName } | { readonly credentialType: CredentialType; readonly ecosystem: Ecosystem }

const NAMED_PROFILES: Record<ProfileName, CertificateProfile> = {
  mdl: MDL_US_PROFILE,
  'mdl-us': MDL_US_PROFILE,
  'mdl-eu': MDL_EU_PROFILE,
  'eudi-pid': EUDI_PID_PROFILE,
  'eudi-eaa': EUDI_EAA_PROFILE,
}

export const PROFILE_NAMES: readonly ProfileName[] = Object.keys(NAMED_PROFILES) as ProfileName[]

const CREDENTIAL_TYPES: readonly string[] = ['mdl', 'pid', 'eaa']
const ECOSYSTEMS: readonly string[] = ['us', 'eu']

export function isProfileName(name: string): name is ProfileName {
  return (PROFILE_NAMES as readonly string[]).includes(name)
}

/**
 * An unknown preset name or axis value throws: minting an mDL IACA for a misspelt EU profile would produce a
 * certificate without any of the EU bits.
 */
export function resolveProfile(selector?: ProfileSelector | string): CertificateProfile {
  if (!selector) return MDL_US_PROFILE
  if (typeof selector === 'string') return namedProfile(selector)
  if ('profile' in selector) return namedProfile(selector.profile)

  const { credentialType, ecosystem } = selector
  if (!CREDENTIAL_TYPES.includes(credentialType) || !ECOSYSTEMS.includes(ecosystem)) {
    throw new Error(
      `Unknown certificate profile selector credentialType="${String(credentialType)}" ecosystem="${String(ecosystem)}" ` +
        `(expected credentialType one of ${CREDENTIAL_TYPES.join(', ')} and ecosystem one of ${ECOSYSTEMS.join(', ')})`,
    )
  }
  if (ecosystem === 'eu') {
    if (credentialType === 'mdl') return MDL_EU_PROFILE
    if (credentialType === 'eaa') return EUDI_EAA_PROFILE
    return EUDI_PID_PROFILE
  }
  // No US PID / EAA ecosystem profile exists — the mDL profile is the closest.
  return MDL_US_PROFILE
}

function namedProfile(name: string): CertificateProfile {
  if (!isProfileName(name)) {
    throw new Error(`Unknown certificate profile "${name}" (expected one of ${PROFILE_NAMES.join(', ')})`)
  }
  return NAMED_PROFILES[name]
}
