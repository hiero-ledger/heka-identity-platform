import { Mdoc } from '@credo-ts/core'

export type CredentialFormat = 'mso_mdoc' | 'dc+sd-jwt' | 'other'

/** What is being verified, in trust terms — derived from Credo's X509 verification context. */
export type TrustSubject =
  | {
      role: 'credential-issuer'
      format: CredentialFormat
      /** The mdoc `docType` or SD-JWT VC `vct`; absent for other formats. */
      credentialType?: string
    }
  | { role: 'access-certificate-authority' }

/** Structural subset of Credo's `X509VerificationContext['verification']` the wallet branches on. */
export type X509VerificationContext = { type: string; credential?: unknown }

/** Key and client attestations, which a holder never verifies, map to `undefined`. */
export function trustSubjectFor(verification: X509VerificationContext): TrustSubject | undefined {
  switch (verification.type) {
    case 'oauth2SecuredAuthorizationRequest':
    case 'openId4VciCredentialIssuerMetadata':
    case 'mdocReaderAuth':
      return { role: 'access-certificate-authority' }
    case 'credential':
      return { role: 'credential-issuer', ...credentialFormat(verification.credential) }
    default:
      return undefined
  }
}

function credentialFormat(credential: unknown): { format: CredentialFormat; credentialType?: string } {
  if (credential instanceof Mdoc) return { format: 'mso_mdoc', credentialType: credential.docType }
  const sdJwt = credential as { compact?: unknown; payload?: { vct?: unknown } } | null | undefined
  if (typeof sdJwt?.compact === 'string' && typeof sdJwt.payload?.vct === 'string') {
    return { format: 'dc+sd-jwt', credentialType: sdJwt.payload.vct }
  }
  return { format: 'other' }
}
