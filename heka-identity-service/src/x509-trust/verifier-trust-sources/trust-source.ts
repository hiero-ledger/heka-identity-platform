import type { TrustedIssuerX509 } from '@credo-ts/core'

/** What a trust source has to know about the X.509-signed credential that is verified. */
export interface VerifiedCredentialKind {
  /** An mdoc is signed under an issuer CA of its own kind (an IACA), every other credential under an `x5c` chain. */
  isMdoc: boolean
  /** Whether the credential's type is one of the types that count as person identification data. */
  isPid: boolean
}

/**
 * One origin of issuer anchors for the service's own verifications. `VerifierTrustAnchorService` asks every source
 * that `VERIFIER_TRUST_SOURCES` enables and unions the answers, so a new origin is a new implementation and one line
 * in that service.
 */
export interface TrustSource {
  /**
   * The issuers this source trusts for such a credential. Called inside a verification, so it reads what the source
   * holds and never fetches.
   */
  trustedIssuers(credential: VerifiedCredentialKind): TrustedIssuerX509[] | Promise<TrustedIssuerX509[]>

  /**
   * Load again what the source takes from outside the service. A failure is the source's own to handle and log.
   * Resolves to `false` when the source could load nothing at all, which the service answers with an earlier next run.
   */
  refresh?(): Promise<boolean>
}
