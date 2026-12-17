import type { TrustSource } from './trust-source'
import type { TrustedIssuerX509 } from '@credo-ts/core'

/**
 * The partner issuers the operator names in `TRUST_LIST_PARTNER_CERTIFICATES` (`config`), trusted for every
 * credential type. The configuration parses the value at startup, so a certificate in it that can't be parsed stops
 * the service and fails no verification.
 */
export class ConfigTrustSource implements TrustSource {
  private readonly issuers: TrustedIssuerX509[]

  /** @param partnerCertificates base64 DER, as the configuration parsed them */
  public constructor(partnerCertificates: string[]) {
    this.issuers = [...new Set(partnerCertificates)].map((certificate) => ({ method: 'x509', issuance: [certificate] }))
  }

  public trustedIssuers(): TrustedIssuerX509[] {
    return this.issuers
  }
}
