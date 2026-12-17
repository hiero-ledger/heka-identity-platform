export const X509_CLIENT_ID_PREFIXES = ['x509_hash', 'x509_san_dns'] as const
export type X509ClientIdPrefix = (typeof X509_CLIENT_ID_PREFIXES)[number]

/** A per-tenant X.509 request signer: a KMS key and its certificate, issued by the service root CA. */
export interface X509Signer {
  id: string
  purpose: 'request-signing'
  clientIdPrefix: X509ClientIdPrefix
  /** KMS key id, re-attached to the parsed certificate on load so Credo can sign with it. */
  keyId: string
  /** Base64 DER of the leaf certificate; the service root that issued it comes from `getServiceRootCertificate`. */
  certificateBase64: string
  /** Hex SHA-256 thumbprint of the leaf certificate. */
  fingerprint: string
  /** Default identity for its (purpose, clientIdPrefix) — used when a request omits a certificateId. */
  isDefault: boolean
  createdAt: string
  notAfter: string
}

export interface ProvisionX509SignerOptions {
  /** Defaults to `x509_hash`. */
  clientIdPrefix?: X509ClientIdPrefix
  /** Mark as the default for its prefix. Defaults to `true` when no default exists yet. */
  makeDefault?: boolean
  /** Certificate validity in days. Defaults to 365. */
  validityDays?: number
}

/**
 * Longest validity a request-signing certificate may be requested with (the service root CA itself
 * lives 10 years; a certificate is additionally capped at the root's remaining lifetime).
 */
export const X509_SIGNER_MAX_VALIDITY_DAYS = 365 * 10
