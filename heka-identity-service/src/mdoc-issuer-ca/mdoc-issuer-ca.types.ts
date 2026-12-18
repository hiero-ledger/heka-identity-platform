/** A per-tenant IACA — the ISO 18013-5 trust anchor (self-signed CA). One per tenant. */
export interface MdocIaca {
  id: string
  /** KMS key id, re-attached to the parsed certificate so the IACA can sign DSCs. */
  keyId: string
  /** Base64 DER IACA certificate. */
  certificateBase64: string
  /** Hex SHA-256 thumbprint of the IACA certificate. */
  fingerprint: string
  /** Certificate subject/issuer common name. */
  commonName: string
  /** ISO 3166-1 alpha-2 country code carried in the cert subject and the scheme trust list entry. */
  country: string
  /** Issuing authority name (the scheme trust list entity); also the cert O (EU profiles) / OU (mDL profile). */
  authorityName: string
  /** Default mdoc docType this IACA is authoritative for (scheme trust list `docTypes`), e.g. the mDL docType. */
  docType: string
  /** Name of the certificate profile this IACA was minted under. */
  profile: string
  /** EN 319 412-1 `organizationIdentifier` baked into the EU DN; reused verbatim for EU DSC issuance. */
  organizationIdentifier?: string
  /** `certificatePolicies` OID every DSC under this IACA carries (EU profiles, EN 319 412-2 §4.3.3). */
  certificatePolicyOid?: string
  createdAt: string
  notAfter: string
}

/** A per-tenant DSC: signs MSOs and chains to the tenant IACA. Short-lived (DSC_VALIDITY_DAYS). */
export interface MdocDsc {
  id: string
  /** KMS key id, re-attached to the parsed certificate so Credo signs the MSO with it. */
  keyId: string
  /** Base64 DER DSC certificate (the leaf placed in the MSO `x5chain`). */
  certificateBase64: string
  /** Hex SHA-256 thumbprint of the DSC certificate. */
  fingerprint: string
  /** Id of the IACA record that signed this DSC. */
  iacaId: string
  /** The DSC the mapper signs with. Prior DSCs are retained (already-issued mdocs embed them). */
  isCurrent: boolean
  createdAt: string
  notAfter: string
}

export interface ProvisionIacaOptions {
  /** Certificate subject/issuer common name. Defaults to `<authorityName> <mDL|PID|EAA> IACA` per the selected profile. */
  commonName?: string
  /** ISO 3166-1 alpha-2 country code. Defaults to the service-wide `MDOC_ISSUER_COUNTRY`. */
  country?: string
  /** Issuing authority name. Defaults to the service-wide `MDOC_ISSUER_AUTHORITY`. */
  authorityName?: string
  /** Default mdoc docType. Defaults to the service-wide `MDOC_DEFAULT_DOCTYPE`. */
  docType?: string
  /** IACA validity in days. Defaults to the selected profile's IACA validity. */
  validityDays?: number
  /** Certificate profile name (see PROFILE_NAMES). Defaults to the service-wide MDOC_ISSUER_PROFILE. */
  profile?: string
  /**
   * EN 319 412-1 `organizationIdentifier` for EU profiles (e.g. `VATDE-0123456789`). Defaults to the
   * service-wide `MDOC_ISSUER_ORGANIZATION_IDENTIFIER`. Required (non-empty) when the profile is EU.
   */
  organizationIdentifier?: string
  /**
   * certificatePolicies OID (EN 319 412-2 §4.3.3). Defaults to the service-wide MDOC_ISSUER_CERTIFICATE_POLICY_OID;
   * required for EU profiles.
   */
  certificatePolicyOid?: string
}
