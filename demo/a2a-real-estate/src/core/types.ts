/**
 * Types of the trust core.
 *
 * Catalog shapes follow AI Catalog at commit 579333fa (specVersion "0.9"), the version ARD v1.0
 * pins; an ARD entry is a catalog entry with ARD's discovery terms (`representativeQueries`,
 * `capabilities`). Members not named here stay in the parsed JSON: a signature payload is built
 * from the object as received, never from these types.
 */

import { REGISTRATION_VCT } from './profiles'

// ---------- AI Catalog / ARD ----------

export interface AiCatalog {
  specVersion: string
  host?: HostInfo
  entries: AiCatalogEntry[]
  extensions?: Record<string, unknown>
}

export interface HostInfo {
  displayName: string
  identifier?: string
  documentationUrl?: string
  logoUrl?: string
}

export interface AiCatalogEntry {
  /** ARD Appendix C: `urn:air:<publisher>:<name>[:<kind>]`. */
  identifier: string
  /** Media type of the artifact, e.g. `application/a2a-agent-card+json`. */
  type: string
  /** Exactly one of `url` and `data`. */
  url?: string
  data?: unknown
  displayName?: string
  description?: string
  tags?: string[]
  version?: string
  updatedAt?: string
  extensions?: Record<string, unknown>
  publisher?: { identifier: string; displayName: string; identityType?: string }
  /** `sha256:<hex>` of the artifact bytes (or of the JCS form of `data`). */
  digest?: string
  trustManifests?: TrustManifest[]
  /** ARD: sample requests this resource serves, the signal registries index. */
  representativeQueries?: string[]
  capabilities?: string[]
}

/** One contributor's claims about the artifact. */
export interface TrustManifest {
  /** Absolute URI of the contributor; for this demo's sellers, their DID. */
  contributor: string
  subject?: ManifestSubject
  signature?: ManifestSignature
  trustSchema?: { identifier: string; version: string; governanceUri?: string; verificationMethods?: string[] }
  attestations?: Attestation[]
  provenance?: Array<{ relation: string; sourceId: string; [member: string]: unknown }>
  extensions?: Record<string, unknown>
}

/** The release a signed manifest speaks about; repeats the entry's fields so the manifest travels on its own. */
export interface ManifestSubject {
  identifier: string
  type: string
  digest?: string
  url?: string
  version?: string
  /** Entry extension key → `sha256:<hex>` of the JCS form of that extension's value. */
  extensionDigests?: Record<string, string>
}

export interface ManifestSignature {
  /** Must equal the manifest's `contributor`. */
  signer: string
  /** Absolute URI of the signer profile; this demo verifies `PUBLISHER_PROFILE` only. */
  profile: string
  issuedAt: string
  expiresAt?: string
  /** Detached compact JWS (`header..signature`) over the JCS form of the manifest without `signature.jws`. */
  jws: string
}

export interface Attestation {
  type: string
  uri: string
  digest?: string
  size?: number
  description?: string
}

// ---------- The registrar's credential (SD-JWT VC claims) ----------

/** The `status` claim of an SD-JWT VC (IETF Token Status List). Heka sets it on every credential it issues. */
export interface TokenStatusClaim {
  status_list: {
    /** Index of this credential in the list. */
    idx: number
    /** Public URL of the status list token (Heka: GET /token-status-lists/{id}). */
    uri: string
  }
}

/** Holder binding: a DID URL or a public key the key-binding JWT is signed with. */
export interface HolderConfirmation {
  kid?: string
  jwk?: Record<string, unknown>
}

export interface RegistrationClaims {
  vct: typeof REGISTRATION_VCT
  iss: string
  /** When present, the seller's DID. */
  sub?: string
  legal_name?: string
  registration_number?: string
  cnf?: HolderConfirmation
  status?: TokenStatusClaim
}

// ---------- Verdicts ----------

/** One verdict per refusal reason the user can act on; the evidence says which check failed and why. */
export enum Verdict {
  Verified = 'VERIFIED',
  /** No manifest from a DID this verifier can check, or an identifier with no publisher domain to bind. */
  NoPublisherManifest = 'NO_PUBLISHER_MANIFEST',
  /** The contributor DID and the publisher domain do not link to each other. */
  PublisherNotLinked = 'PUBLISHER_NOT_LINKED',
  SignatureInvalid = 'SIGNATURE_INVALID',
  /** The signed subject does not cover this entry's release, or not the extensions this verifier needs. */
  ReleaseNotCovered = 'RELEASE_NOT_COVERED',
  /** Bytes differ from the signed digest: the agent card, a required extension or the attestation. */
  DigestMismatch = 'DIGEST_MISMATCH',
  AttestationInvalid = 'ATTESTATION_INVALID',
  /** A valid registration presented for another seller or another entry. */
  SubjectMismatch = 'SUBJECT_MISMATCH',
  UntrustedIssuer = 'UNTRUSTED_ISSUER',
  /** The registrar has suspended the registration (token status list). */
  Revoked = 'REVOKED',
  /** The status list could not be read: refused, since a live registration cannot be confirmed. */
  StatusUnavailable = 'STATUS_UNAVAILABLE',
  /** Something the publisher serves could not be fetched. */
  Unavailable = 'UNAVAILABLE',
}

/** The checks, in the order they run; the evidence lists the ones that ran. */
export type CheckId =
  | 'publisher-identifier'
  | 'publisher-manifest'
  | 'did-resolution'
  | 'linked-domain'
  | 'domain-linkage'
  | 'manifest-signature'
  | 'release-coverage'
  | 'artifact-digest'
  | 'extension-digests'
  | 'attestation'
  | 'registration-presentation'
  | 'holder-binding'
  | 'trusted-issuer'
  | 'registration-status'

export interface EvidenceCheck {
  check: CheckId
  passed: boolean
  detail: string
}

/**
 * AI Catalog makes consumers tell these apart: a matching binding, one that could not be checked
 * (missing member, unsupported digest, value that is not JCS input), and an extension the manifest
 * does not select.
 */
export type ExtensionBinding = 'verified' | 'mismatch' | 'unverifiable' | 'not-selected'

/** What the chat's evidence drawer shows, and what the audit log records with the verdict. */
export interface VerificationEvidence {
  entryIdentifier: string
  publisherDomain?: string
  contributor?: string
  linkedOrigin?: string
  signatureKid?: string
  signedAt?: string
  extensions?: Record<string, ExtensionBinding>
  attestationUri?: string
  issuer?: string
  registration?: { legalName?: string; registrationNumber?: string }
  status?: { uri: string; idx: number; revoked?: boolean }
  checks: EvidenceCheck[]
  failureDetail?: string
}

export interface VerificationResult {
  verdict: Verdict
  evidence: VerificationEvidence
  verifiedAt: string
  /**
   * Only with VERIFIED: the agent card as the bytes the signed digest matched, parsed. A client
   * connects to what is in here, not to a second fetch and never to the registry's copy.
   */
  card?: unknown
  /** Only with VERIFIED: the values of the extensions the publisher's manifest signs, by key. */
  authenticatedExtensions?: Record<string, unknown>
}

// ---------- The credential the seller agent asks the user for ----------

export const ROLE_CREDENTIAL_VCT = 'urn:heka:role-credential:v1'

// ---------- Audit ----------

export type AuditEventType =
  'verification' | 'authorization' | 'denial' | 'revocation' | 'issuance' | 'engagement_refused'

export interface AuditEvent {
  id: string
  type: AuditEventType
  timestamp: string
  subject: string
  outcome: string
  evidence?: unknown
}
