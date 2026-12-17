/**
 * Configuration-supplied anchors, used next to the learned ones (see `composeTrustedCertificates`); empty unless
 * configured.
 */
export interface StaticAnchorEnv {
  /**
   * mdoc issuer anchors (IACA / issuer certificates, base64 DER; comma-separated, PEM accepted).
   * Only needed for an issuer that publishes no trust list — tenant issuers are learned from the Heka
   * scheme list.
   */
  TRUSTED_MDOC_ISSUER_CERTIFICATES?: string
  /**
   * OpenID4VP request-signer anchors of a verifier outside the Heka service root (base64 DER; comma-separated,
   * PEM accepted): its request-signing leaf or its CA. A Heka service's request signers are leaves under
   * its service root, which anchors them for both `x509_hash` and `x509_san_dns`.
   */
  TRUSTED_REQUEST_SIGNER_CERTIFICATES?: string
}

export interface StaticAnchors {
  mdocIssuers: string[]
  requestSigners: string[]
  /**
   * The Heka service root CA (`HEKA_SERVICE_ROOT_CERTIFICATE`, zero or one entry): chain root of the SD-JWT VC
   * `x5c` issuer leaves and of the request-signing / access-certificate leaves. Never an mdoc issuer anchor.
   */
  serviceRoots: string[]
}
