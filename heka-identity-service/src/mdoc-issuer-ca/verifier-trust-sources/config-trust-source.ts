import type { TrustSource } from './trust-source'
import type { TrustedIssuerX509 } from '@credo-ts/core'

import { parseConfiguredAnchors } from '../certificate-list'

/**
 * The partner issuers the operator names in `TRUST_LIST_PARTNER_CERTIFICATES` (`config`), trusted for every
 * credential type. The value is read once: a certificate in it that can't be parsed fails at startup and not in
 * every verification.
 */
export class ConfigTrustSource implements TrustSource {
  private readonly issuers: TrustedIssuerX509[]

  public constructor(partnerCertificates: string) {
    let certificates: string[]
    try {
      certificates = parseConfiguredAnchors(partnerCertificates).map((certificate) => certificate.toString('base64'))
    } catch (error) {
      throw new Error('TRUST_LIST_PARTNER_CERTIFICATES holds a value that is not an X.509 certificate', {
        cause: error,
      })
    }
    this.issuers = [...new Set(certificates)].map((certificate) => ({ method: 'x509', issuance: [certificate] }))
  }

  public trustedIssuers(): TrustedIssuerX509[] {
    return this.issuers
  }
}
