import type { TrustSource, VerifiedCredentialKind } from './trust-source'
import type { TrustedIssuerX509 } from '@credo-ts/core'
import type { Agent } from 'common/agent'
import type { X509SignerService } from 'x509-signing'

import { readIacaRegistry } from '../iaca-registry'

/**
 * The tenants' own issuers (`registry`): the IACA of each tenant for an mdoc, and the service root for every other
 * credential, whose `x5c` chain a tenant's issuer certificate starts.
 *
 * The two never mix. A leaf under the service root must not be able to sign an mdoc, and an IACA signs nothing but
 * mdoc document signers.
 */
export class RegistryTrustSource implements TrustSource {
  public constructor(
    private readonly agent: Agent,
    private readonly x509SignerService: X509SignerService,
  ) {}

  public async trustedIssuers({ isMdoc }: VerifiedCredentialKind): Promise<TrustedIssuerX509[]> {
    if (!isMdoc) {
      const root = await this.x509SignerService.getServiceRootCertificate()
      return root ? [{ method: 'x509', issuance: [root.certificateBase64] }] : []
    }
    const iacas = new Set((await readIacaRegistry(this.agent)).map((entry) => entry.certificateBase64))
    return [...iacas].map((certificate) => ({ method: 'x509', issuance: [certificate] }))
  }
}
