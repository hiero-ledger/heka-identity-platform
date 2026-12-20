/**
 * The verification engine: the part of the demo that decides whether a discovered seller agent
 * is who it says it is.
 *
 * An entry is VERIFIED when one of its trust manifests is the publisher's, under the demo's
 * "DID + Linked Domains" profile (src/core/profiles.ts), and carries a live registration from a
 * registrar this user agent trusts. In order, stopping at the first failure:
 *
 *   1. the identifier is `urn:air:<publisher>:…` with a domain as publisher (ARD Appendix C)
 *   2. a manifest's contributor is a DID of a method the profile covers
 *   3. the DID resolves and is not deactivated
 *   4. its `LinkedDomains` service names `https://<publisher>` (ARD §4.5.1: same domain, no subdomain)
 *   5. that origin's DID Configuration holds a valid Domain Linkage Credential from the DID
 *   6. the manifest signature verifies under the profile, signed by the contributor
 *   7. the signed subject covers this entry's release (AI Catalog Entry Release Coverage)
 *   8. the agent card's bytes match the signed digest
 *   9. the extensions this user agent needs (the listings URL) match their signed digests
 *  10. the registration attestation is fetched and matches its signed digest
 *  11. the registration presentation verifies: issuer signature, validity, key-binding JWT
 *  12. it belongs to this seller and this release: holder key, `aud` and `nonce`
 *  13. its issuer is a registrar this user agent trusts
 *  14. the registration is not suspended (token status list), checked last because it is live state
 *
 * When several manifests qualify at step 2, each is checked on its own (ARD and AI Catalog: array
 * order means nothing, and a third party's manifest never makes the entry fail); the entry is
 * VERIFIED when one of them passes, and otherwise reports the one that got furthest.
 *
 * What the engine trusts is what the publisher signed, so it does not matter where the entry came
 * from: a registry's copy verifies exactly like the publisher's own catalog, and a registry that
 * changes anything signed makes the entry fail. External capabilities (DID resolution, SD-JWT
 * verification, the status list, HTTP) are injected, so every verdict is unit-testable.
 */

import { domainToASCII } from 'node:url'

import {
  didMethod,
  DidDocumentJson,
  ed25519PublicKeyFromJwk,
  isAssertionKey,
  linkedDomainOrigins,
  ResolvedDid,
  assertionKey,
} from './did-document'
import { checkDigest, parseDigest } from './digest'
import { publisherOrigin, verifyDomainLinkage } from './domain-linkage'
import { canonicalize } from './jcs'
import { decodeBase64url } from './jws'
import {
  DID_CONFIGURATION_PATH,
  PROFILE_DID_METHODS,
  REGISTRATION_ATTESTATION_TYPE,
  REGISTRATION_VCT,
} from './profiles'
import { checkReleaseCoverage, extensionBinding, verifyManifestSignature } from './trust-manifest'
import {
  AiCatalogEntry,
  CheckId,
  ExtensionBinding,
  HolderConfirmation,
  TokenStatusClaim,
  TrustManifest,
  Verdict,
  VerificationEvidence,
  VerificationResult,
} from './types'

/** The outcome of verifying an SD-JWT VC presentation cryptographically. */
export interface PresentationVerification {
  /**
   * True only when the issuer signature, the validity window, the key-binding JWT (signed with the
   * credential's `cnf` key) and its `sd_hash` all verify. A presentation without a key-binding JWT
   * is not valid. The status is not part of this: see `checkStatus`.
   */
  valid: boolean
  error?: string
  /** The credential's claims after disclosure. */
  claims?: Record<string, unknown>
  /** The verified key-binding JWT's payload (`aud`, `nonce`, `iat`, `sd_hash`). */
  keyBinding?: Record<string, unknown>
}

export interface VerifierDependencies {
  /** Resolve a DID on the run's ledger; reject when it cannot be resolved. */
  resolveDid(did: string): Promise<ResolvedDid>
  verifyPresentation(compact: string): Promise<PresentationVerification>
  /**
   * Read the credential's token status list entry now: `true` when it is revoked. Rejects when the
   * list cannot be fetched or verified, which the engine refuses as STATUS_UNAVAILABLE.
   */
  checkStatus(compact: string, status: TokenStatusClaim): Promise<boolean>
  /** Applies the network policy (timeouts, which hosts may be reached); the engine only reads responses. */
  fetchFn?: typeof fetch
}

export interface VerifierOptions extends VerifierDependencies {
  /** Registrar DIDs whose registrations this user agent accepts. */
  trustedIssuers: string[]
  /** Entry extensions that must be signed by the publisher for the entry to be usable (the listings URL). */
  requiredExtensions?: string[]
  /** DID methods the injected resolver covers; defaults to the profile's methods. */
  supportedDidMethods?: readonly string[]
  now?: () => Date
  clockSkewSeconds?: number
  /** Ceiling for any fetched document (agent card, DID Configuration, attestation). */
  maxDocumentBytes?: number
}

// ARD Appendix C: exactly three or four colon-separated parts; the publisher is the first after `urn:air:`.
const AIR_URN = /^urn:air:([^:]+):[^:]+(?::[^:]+)?$/
const LDH_DOMAIN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

/**
 * The publisher domain of an ARD identifier as a lowercase A-label (ARD §4.5.1 compares it that
 * way), or undefined when the identifier has none: another URI form, an IP address, a single label.
 */
export function urnPublisherDomain(identifier: unknown): string | undefined {
  const raw = typeof identifier === 'string' ? AIR_URN.exec(identifier)?.[1] : undefined
  if (!raw) return undefined
  const ascii = domainToASCII(raw)
  const topLabel = ascii.split('.').pop() ?? ''
  return LDH_DOMAIN.test(ascii) && !/^\d+$/.test(topLabel) ? ascii : undefined
}

/**
 * The verdict of each check that can fail. A refusal names its own verdict; this table is for an
 * error nobody anticipated, which still refuses, under the check that was running.
 */
const CHECK_VERDICT: Record<CheckId, Verdict> = {
  'publisher-identifier': Verdict.NoPublisherManifest,
  'publisher-manifest': Verdict.NoPublisherManifest,
  'did-resolution': Verdict.PublisherNotLinked,
  'linked-domain': Verdict.PublisherNotLinked,
  'domain-linkage': Verdict.PublisherNotLinked,
  'manifest-signature': Verdict.SignatureInvalid,
  'release-coverage': Verdict.ReleaseNotCovered,
  'artifact-digest': Verdict.DigestMismatch,
  'extension-digests': Verdict.DigestMismatch,
  attestation: Verdict.AttestationInvalid,
  'registration-presentation': Verdict.AttestationInvalid,
  'holder-binding': Verdict.SubjectMismatch,
  'trusted-issuer': Verdict.UntrustedIssuer,
  'registration-status': Verdict.StatusUnavailable,
}
const CHECK_ORDER = Object.keys(CHECK_VERDICT) as CheckId[]

class Refusal extends Error {
  constructor(
    readonly verdict: Verdict,
    readonly check: CheckId,
    detail: string
  ) {
    super(detail)
  }
}

type Fetched = { ok: true; bytes: Buffer } | { ok: false; status?: number; reason: string }

async function fetchBytes(fetchFn: typeof fetch, url: string, maxBytes: number): Promise<Fetched> {
  try {
    const response = await fetchFn(url)
    if (!response.ok) return { ok: false, status: response.status, reason: `HTTP ${response.status}` }
    if (Number(response.headers.get('content-length')) > maxBytes)
      return { ok: false, reason: 'the response is too large' }
    // Bytes, not text(): a digest covers the exact bytes, and decoding would drop a byte-order mark.
    const bytes = Buffer.from(await response.arrayBuffer())
    if (bytes.length > maxBytes) return { ok: false, reason: 'the response is too large' }
    return { ok: true, bytes }
  } catch (error) {
    return { ok: false, reason: message(error) }
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Whether the credential's holder key is an assertion key of the contributor DID. */
function holderKeyIsContributors(
  cnf: HolderConfirmation | undefined,
  didDocument: DidDocumentJson,
  did: string
): boolean {
  try {
    if (typeof cnf?.kid === 'string') {
      if (cnf.kid.startsWith(`${did}#`)) return Boolean(assertionKey(didDocument, did, cnf.kid))
      // did:jwk carries the key itself: did:jwk:<base64url JWK>[#0].
      const jwk = /^did:jwk:([A-Za-z0-9_-]+)(?:#.*)?$/.exec(cnf.kid)?.[1]
      if (!jwk) return false
      const key = JSON.parse(decodeBase64url(jwk, 'the did:jwk key').toString('utf8'))
      return isAssertionKey(didDocument, did, ed25519PublicKeyFromJwk(key))
    }
    if (cnf?.jwk) return isAssertionKey(didDocument, did, ed25519PublicKeyFromJwk(cnf.jwk))
  } catch {
    // A holder key that cannot be read is not the contributor's.
  }
  return false
}

interface Context {
  options: VerifierOptions
  fetchFn: typeof fetch
  now: Date
  skewSeconds: number
  maxBytes: number
}

/** Steps 3–14 for one manifest. Records each check in `evidence` and throws a `Refusal` at the first failure. */
async function verifyManifest(
  entry: AiCatalogEntry,
  manifest: TrustManifest,
  publisher: string,
  evidence: VerificationEvidence,
  context: Context
): Promise<Pick<VerificationResult, 'card' | 'authenticatedExtensions'>> {
  const { options, fetchFn, now, skewSeconds, maxBytes } = context
  const pass = (check: CheckId, detail: string) => evidence.checks.push({ check, passed: true, detail })
  const did = manifest.contributor
  evidence.contributor = did

  // 3. The DID resolves to a live document of its own.
  let resolved: ResolvedDid
  try {
    resolved = await options.resolveDid(did)
  } catch (error) {
    throw new Refusal(Verdict.PublisherNotLinked, 'did-resolution', `${did} does not resolve: ${message(error)}`)
  }
  if (resolved.deactivated) throw new Refusal(Verdict.PublisherNotLinked, 'did-resolution', `${did} is deactivated`)
  const didDocument = resolved.didDocument
  if (didDocument?.id !== did) {
    throw new Refusal(Verdict.PublisherNotLinked, 'did-resolution', `the document resolved for ${did} is not its own`)
  }
  pass('did-resolution', `${did} resolves`)

  // 4. The DID names the publisher's origin.
  const origins = linkedDomainOrigins(didDocument)
  const origin = publisherOrigin(origins, publisher)
  if (!origin) {
    throw new Refusal(
      Verdict.PublisherNotLinked,
      'linked-domain',
      origins.length
        ? `the DID links ${origins.join(', ')}, not https://${publisher}`
        : 'the DID document has no LinkedDomains service'
    )
  }
  evidence.linkedOrigin = origin
  pass('linked-domain', `the DID links ${origin}`)

  // 5. The origin confirms the DID.
  const configurationUrl = `${origin}${DID_CONFIGURATION_PATH}`
  const configuration = await fetchBytes(fetchFn, configurationUrl, maxBytes)
  if (!configuration.ok) {
    // A domain that answers "not here" does not confirm the DID; one that does not answer is unknown.
    const absent = configuration.status === 404 || configuration.status === 410
    throw new Refusal(
      absent ? Verdict.PublisherNotLinked : Verdict.Unavailable,
      'domain-linkage',
      absent ? `${origin} serves no DID Configuration` : `could not fetch ${configurationUrl}: ${configuration.reason}`
    )
  }
  let configurationJson: unknown
  try {
    configurationJson = JSON.parse(configuration.bytes.toString('utf8'))
  } catch {
    throw new Refusal(Verdict.PublisherNotLinked, 'domain-linkage', `the DID Configuration at ${origin} is not JSON`)
  }
  const linkage = verifyDomainLinkage(configurationJson, { did, origin, didDocument, now, skewSeconds })
  if (!linkage.linked) {
    throw new Refusal(Verdict.PublisherNotLinked, 'domain-linkage', `DID Configuration at ${origin}: ${linkage.reason}`)
  }
  pass('domain-linkage', `${origin} confirms the DID`)

  // 6. The contributor signed the manifest.
  try {
    const { kid, issuedAt } = verifyManifestSignature(manifest, { didDocument, now, skewSeconds })
    evidence.signatureKid = kid
    evidence.signedAt = issuedAt
  } catch (error) {
    throw new Refusal(Verdict.SignatureInvalid, 'manifest-signature', message(error))
  }
  pass('manifest-signature', `signed with ${evidence.signatureKid}`)

  // 7. What it signed is this entry's release.
  if ((entry.url === undefined) === (entry.data === undefined)) {
    throw new Refusal(Verdict.ReleaseNotCovered, 'release-coverage', 'the entry must have exactly one of url and data')
  }
  try {
    checkReleaseCoverage(entry, manifest)
  } catch (error) {
    throw new Refusal(Verdict.ReleaseNotCovered, 'release-coverage', message(error))
  }
  pass('release-coverage', `the signed subject is this entry${entry.version ? `, version ${entry.version}` : ''}`)

  // 8. The agent card is the one signed.
  let artifact: Buffer
  if (entry.url !== undefined) {
    const fetched = await fetchBytes(fetchFn, entry.url, maxBytes)
    if (!fetched.ok)
      throw new Refusal(Verdict.Unavailable, 'artifact-digest', `could not fetch ${entry.url}: ${fetched.reason}`)
    artifact = fetched.bytes
  } else {
    try {
      artifact = Buffer.from(canonicalize(entry.data), 'utf8')
    } catch (error) {
      throw new Refusal(
        Verdict.DigestMismatch,
        'artifact-digest',
        `the inline data cannot be hashed: ${message(error)}`
      )
    }
  }
  const artifactCheck = checkDigest(artifact, entry.digest)
  if (artifactCheck !== 'match') {
    throw new Refusal(
      Verdict.DigestMismatch,
      'artifact-digest',
      artifactCheck === 'mismatch'
        ? 'the agent card is not the one the publisher signed'
        : `unsupported digest ${entry.digest}`
    )
  }
  let card: unknown
  try {
    card = entry.url !== undefined ? JSON.parse(artifact.toString('utf8')) : entry.data
  } catch {
    // Verified bytes that are not JSON: the entry is still the publisher's, there is just no card to read.
  }
  pass('artifact-digest', 'the agent card matches the signed digest')

  // 9. The extensions the user agent relies on are the ones signed.
  const required = options.requiredExtensions ?? []
  const digests = manifest.subject?.extensionDigests
  const selected = digests && typeof digests === 'object' && !Array.isArray(digests) ? Object.keys(digests) : []
  const bindings: Record<string, ExtensionBinding> = {}
  for (const key of new Set([...selected, ...required])) bindings[key] = extensionBinding(entry, manifest, key)
  evidence.extensions = bindings
  for (const key of required) {
    if (bindings[key] === 'not-selected') {
      throw new Refusal(
        Verdict.ReleaseNotCovered,
        'extension-digests',
        `the publisher's manifest does not sign the ${key} extension`
      )
    }
    if (bindings[key] !== 'verified') {
      throw new Refusal(
        Verdict.DigestMismatch,
        'extension-digests',
        bindings[key] === 'mismatch'
          ? `the ${key} extension is not the value the publisher signed`
          : `the ${key} extension cannot be checked against its signed digest`
      )
    }
  }
  const authenticatedExtensions = Object.fromEntries(
    Object.entries(bindings)
      .filter(([, binding]) => binding === 'verified')
      .map(([key]) => [key, entry.extensions?.[key]])
  )
  pass('extension-digests', required.length ? `signed: ${required.join(', ')}` : 'none required')

  // 10. The registration attestation is the one signed.
  const attestations = Array.isArray(manifest.attestations) ? manifest.attestations : []
  const attestation = attestations.find((item) => item?.type === REGISTRATION_ATTESTATION_TYPE)
  if (!attestation)
    throw new Refusal(Verdict.AttestationInvalid, 'attestation', 'the manifest carries no registration attestation')
  evidence.attestationUri = attestation.uri
  if (!parseDigest(attestation.digest)) {
    throw new Refusal(Verdict.AttestationInvalid, 'attestation', 'the registration attestation has no supported digest')
  }
  let isHttps = false
  try {
    isHttps = new URL(attestation.uri).protocol === 'https:'
  } catch {
    // isHttps stays false
  }
  if (!isHttps)
    throw new Refusal(Verdict.AttestationInvalid, 'attestation', 'the registration attestation is not at an https URL')
  const fetchedAttestation = await fetchBytes(fetchFn, attestation.uri, maxBytes)
  if (!fetchedAttestation.ok) {
    throw new Refusal(
      Verdict.Unavailable,
      'attestation',
      `could not fetch ${attestation.uri}: ${fetchedAttestation.reason}`
    )
  }
  // AI Catalog: a response larger than the declared size is rejected.
  if (typeof attestation.size === 'number' && fetchedAttestation.bytes.length > attestation.size) {
    throw new Refusal(
      Verdict.AttestationInvalid,
      'attestation',
      'the registration attestation is larger than its declared size'
    )
  }
  if (checkDigest(fetchedAttestation.bytes, attestation.digest) !== 'match') {
    throw new Refusal(
      Verdict.DigestMismatch,
      'attestation',
      'the registration attestation is not the one the publisher signed'
    )
  }
  const compact = fetchedAttestation.bytes.toString('utf8').trim()
  pass('attestation', 'fetched, and matches the signed digest')

  // 11. It is a valid registration presentation.
  let presentation: Awaited<ReturnType<VerifierDependencies['verifyPresentation']>>
  try {
    presentation = await options.verifyPresentation(compact)
  } catch (error) {
    presentation = { valid: false, error: message(error) }
  }
  const claims = presentation.claims
  if (!presentation.valid || !claims) {
    throw new Refusal(
      Verdict.AttestationInvalid,
      'registration-presentation',
      presentation.error ?? 'the presentation does not verify'
    )
  }
  if (claims.vct !== REGISTRATION_VCT) {
    throw new Refusal(
      Verdict.AttestationInvalid,
      'registration-presentation',
      `${JSON.stringify(claims.vct)} is not the registration credential`
    )
  }
  const issuer = typeof claims.iss === 'string' ? claims.iss : undefined
  evidence.issuer = issuer
  evidence.registration = {
    legalName: typeof claims.legal_name === 'string' ? claims.legal_name : undefined,
    registrationNumber: typeof claims.registration_number === 'string' ? claims.registration_number : undefined,
  }
  pass('registration-presentation', 'the issuer signature and the key binding verify')

  // 12. It is this seller's registration, presented for this entry and this release.
  const cnf = claims.cnf as HolderConfirmation | undefined
  if (!cnf)
    throw new Refusal(Verdict.SubjectMismatch, 'holder-binding', 'the registration is not bound to a holder key')
  if (!holderKeyIsContributors(cnf, didDocument, did)) {
    throw new Refusal(
      Verdict.SubjectMismatch,
      'holder-binding',
      `the registration is bound to a key that is not ${did}'s`
    )
  }
  if (claims.sub !== undefined && claims.sub !== did) {
    throw new Refusal(Verdict.SubjectMismatch, 'holder-binding', `the registration was issued to ${String(claims.sub)}`)
  }
  const keyBinding = presentation.keyBinding ?? {}
  if (keyBinding.aud !== entry.identifier) {
    throw new Refusal(
      Verdict.SubjectMismatch,
      'holder-binding',
      `the registration was presented to ${JSON.stringify(keyBinding.aud)}, not to this entry`
    )
  }
  if (keyBinding.nonce !== entry.digest) {
    throw new Refusal(
      Verdict.SubjectMismatch,
      'holder-binding',
      'the registration was presented for another release of the agent card'
    )
  }
  pass('holder-binding', `held by ${did}, presented for this entry and release`)

  // 13. The registrar is one this user agent trusts.
  if (!issuer || !options.trustedIssuers.includes(issuer)) {
    throw new Refusal(
      Verdict.UntrustedIssuer,
      'trusted-issuer',
      `${issuer ?? 'an unnamed issuer'} is not a trusted registrar`
    )
  }
  pass('trusted-issuer', `${issuer} is a trusted registrar`)

  // 14. The registration is live. Never cached: suspension takes effect on the next verification.
  const status = claims.status as TokenStatusClaim | undefined
  const pointer = status?.status_list
  if (typeof pointer?.uri !== 'string' || typeof pointer.idx !== 'number') {
    throw new Refusal(
      Verdict.AttestationInvalid,
      'registration-status',
      'the registration has no status, so it could never be suspended'
    )
  }
  evidence.status = { uri: pointer.uri, idx: pointer.idx }
  let revoked: boolean
  try {
    revoked = await options.checkStatus(compact, status as TokenStatusClaim)
  } catch (error) {
    throw new Refusal(
      Verdict.StatusUnavailable,
      'registration-status',
      `the status list could not be read: ${message(error)}`
    )
  }
  evidence.status.revoked = revoked
  if (revoked)
    throw new Refusal(Verdict.Revoked, 'registration-status', 'the registrar has suspended this registration')
  pass('registration-status', 'the registration is active')

  return { card, authenticatedExtensions }
}

export async function verifyEntry(entry: AiCatalogEntry, options: VerifierOptions): Promise<VerificationResult> {
  const context: Context = {
    options,
    fetchFn: options.fetchFn ?? fetch,
    now: options.now?.() ?? new Date(),
    skewSeconds: options.clockSkewSeconds ?? 60,
    maxBytes: options.maxDocumentBytes ?? 256 * 1024,
  }
  const evidence: VerificationEvidence = { entryIdentifier: entry.identifier, checks: [] }
  const refuse = (verdict: Verdict, check: CheckId, detail: string): VerificationResult => ({
    verdict,
    evidence: { ...evidence, checks: [...evidence.checks, { check, passed: false, detail }], failureDetail: detail },
    verifiedAt: context.now.toISOString(),
  })

  // 1. Only a domain-anchored identifier has a publisher to bind.
  const publisher = urnPublisherDomain(entry.identifier)
  if (!publisher) {
    return refuse(
      Verdict.NoPublisherManifest,
      'publisher-identifier',
      'the identifier is not urn:air:<publisher domain>:…, so there is no publisher to verify'
    )
  }
  evidence.publisherDomain = publisher
  evidence.checks.push({ check: 'publisher-identifier', passed: true, detail: `published under ${publisher}` })

  // 2. Manifests from DIDs this verifier can check. Others (third parties, other frameworks) are left alone.
  const methods = options.supportedDidMethods ?? PROFILE_DID_METHODS
  const candidates = (Array.isArray(entry.trustManifests) ? entry.trustManifests : []).filter((manifest) => {
    const method = typeof manifest?.contributor === 'string' ? didMethod(manifest.contributor) : undefined
    return method !== undefined && methods.includes(method)
  })
  if (!candidates.length) {
    return refuse(
      Verdict.NoPublisherManifest,
      'publisher-manifest',
      `no trust manifest from a ${methods.map((m) => `did:${m}`).join(' or ')} contributor`
    )
  }
  evidence.checks.push({
    check: 'publisher-manifest',
    passed: true,
    detail: `${candidates.length} manifest${candidates.length === 1 ? '' : 's'} from a supported DID`,
  })

  let furthest: { result: VerificationResult; passed: number } | undefined
  for (const manifest of candidates) {
    const own: VerificationEvidence = { ...evidence, checks: [...evidence.checks] }
    try {
      const verified = await verifyManifest(entry, manifest, publisher, own, context)
      return { verdict: Verdict.Verified, evidence: own, verifiedAt: context.now.toISOString(), ...verified }
    } catch (error) {
      let refusal: Refusal
      if (error instanceof Refusal) {
        refusal = error
      } else {
        // Every passed check is recorded, so the one that was running is the next in order.
        const running = CHECK_ORDER[CHECK_ORDER.indexOf(own.checks[own.checks.length - 1].check) + 1]
        refusal = new Refusal(CHECK_VERDICT[running], running, `verification failed: ${message(error)}`)
      }
      const failed = { check: refusal.check, passed: false, detail: refusal.message }
      const result: VerificationResult = {
        verdict: refusal.verdict,
        evidence: { ...own, checks: [...own.checks, failed], failureDetail: refusal.message },
        verifiedAt: context.now.toISOString(),
      }
      // Ties keep the earlier manifest.
      if (!furthest || own.checks.length > furthest.passed) furthest = { result, passed: own.checks.length }
    }
  }
  return (furthest as { result: VerificationResult }).result
}
