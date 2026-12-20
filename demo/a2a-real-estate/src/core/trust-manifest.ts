/**
 * Signing and verifying a Trust Manifest under the demo's publisher profile, and the AI Catalog
 * checks that tie a signed manifest to an entry: Entry Release Coverage and Extension Digest
 * Verification.
 *
 * The rules follow AI Catalog at 579333fa ("Signature Object", "Signed Payload and JWS
 * Construction", "Signature Acceptance and Time"), with what the profile adds: EdDSA only, a
 * protected header of exactly `alg`, `typ` and `kid`, and a `kid` that is an `assertionMethod` key
 * of the contributor DID.
 */

import { assertionKey, DidDocumentJson } from './did-document'
import { checkDigest } from './digest'
import { canonicalize } from './jcs'
import { base64url, Ed25519Signer, parseCompactJws, signDetachedJws, verifyEd25519 } from './jws'
import { PROFILE_JWS_ALG, PUBLISHER_PROFILE, TRUST_MANIFEST_JWS_TYP } from './profiles'
import { AiCatalogEntry, ExtensionBinding, ManifestSignature, TrustManifest } from './types'

/**
 * The signed payload: the manifest with only its own `signature.jws` and `additionalSignatures`
 * left out. Not recursive: members of those names deeper down stay, and so does every member
 * this code does not know.
 */
export function manifestSigningPayload(manifest: Record<string, unknown>): Record<string, unknown> {
  const { additionalSignatures: _reserved, ...payload } = manifest
  const signature = payload.signature
  if (signature && typeof signature === 'object' && !Array.isArray(signature)) {
    const { jws: _jws, ...signed } = signature as Record<string, unknown>
    payload.signature = signed
  }
  return payload
}

/** Sign a manifest as its contributor, under the publisher profile. */
export async function signTrustManifest(
  manifest: Omit<TrustManifest, 'signature'>,
  options: { kid: string; issuedAt: Date; expiresAt?: Date; sign: Ed25519Signer }
): Promise<TrustManifest> {
  const signature: Omit<ManifestSignature, 'jws'> = {
    signer: manifest.contributor,
    profile: PUBLISHER_PROFILE,
    issuedAt: options.issuedAt.toISOString(),
    ...(options.expiresAt ? { expiresAt: options.expiresAt.toISOString() } : {}),
  }
  // Signed as it will be published: JSON drops undefined members, which JCS would refuse.
  const unsigned = JSON.parse(JSON.stringify({ ...manifest, signature })) as Omit<TrustManifest, 'signature'> & {
    signature: typeof signature
  }
  const header = { alg: PROFILE_JWS_ALG, typ: TRUST_MANIFEST_JWS_TYP, kid: options.kid }
  const payload = Buffer.from(canonicalize(manifestSigningPayload(unsigned)), 'utf8')
  const jws = await signDetachedJws(header, payload, options.sign)
  return { ...unsigned, signature: { ...signature, jws } }
}

// RFC 3339 date-time (T and Z may be lowercase); Date.parse then checks the calendar values.
const RFC3339 = /^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(\.\d+)?([Zz]|[+-]\d{2}:\d{2})$/

function instant(value: unknown, member: string): number {
  const time = typeof value === 'string' && RFC3339.test(value) ? Date.parse(value) : NaN
  if (Number.isNaN(time)) throw new Error(`signature.${member} is not an RFC 3339 timestamp`)
  return time
}

const FORBIDDEN_HEADER_MEMBERS = ['b64', 'crit', 'jku', 'jwk', 'x5u', 'x5c']

/**
 * Verify a manifest's signature under the publisher profile against the contributor's resolved
 * DID document. Throws with the reason when it is not an acceptable endorsement right now.
 */
export function verifyManifestSignature(
  manifest: TrustManifest,
  options: { didDocument: DidDocumentJson; now: Date; skewSeconds: number }
): { kid: string; issuedAt: string } {
  const signature = manifest.signature as Partial<Record<keyof ManifestSignature, unknown>> | undefined
  if (!signature || typeof signature !== 'object') throw new Error('the manifest is not signed')
  for (const member of ['signer', 'profile', 'issuedAt', 'jws'] as const) {
    if (typeof signature[member] !== 'string') throw new Error(`signature.${member} is missing`)
  }
  // Exact, case-sensitive and unnormalized: the comparison AI Catalog and ARD prescribe.
  if (signature.signer !== manifest.contributor) throw new Error('signature.signer is not the contributor')
  if (signature.profile !== PUBLISHER_PROFILE) {
    throw new Error(`profile ${JSON.stringify(signature.profile)} is not one this verifier supports`)
  }

  const issuedAt = instant(signature.issuedAt, 'issuedAt')
  const expiresAt = signature.expiresAt === undefined ? undefined : instant(signature.expiresAt, 'expiresAt')
  if (expiresAt !== undefined && expiresAt <= issuedAt) throw new Error('signature.expiresAt is not after issuedAt')
  const now = options.now.getTime()
  const skew = options.skewSeconds * 1000
  if (now + skew < issuedAt) throw new Error('the signature is not valid yet (issuedAt is in the future)')
  if (expiresAt !== undefined && now - skew >= expiresAt) throw new Error('the signature has expired')

  const jws = parseCompactJws(signature.jws, { detached: true })
  const { header } = jws
  if (header.typ !== TRUST_MANIFEST_JWS_TYP)
    throw new Error(`typ ${JSON.stringify(header.typ)} is not ${TRUST_MANIFEST_JWS_TYP}`)
  if (header.alg !== PROFILE_JWS_ALG) throw new Error(`alg ${JSON.stringify(header.alg)} is not ${PROFILE_JWS_ALG}`)
  const forbidden = FORBIDDEN_HEADER_MEMBERS.filter((member) => member in header)
  if (forbidden.length) throw new Error(`the protected header must not contain ${forbidden.join(', ')}`)
  const unknown = Object.keys(header).filter((member) => !['alg', 'typ', 'kid'].includes(member))
  if (unknown.length)
    throw new Error(`the protected header has members the profile does not define: ${unknown.join(', ')}`)

  const key = assertionKey(options.didDocument, manifest.contributor, header.kid)
  const payload = base64url(canonicalize(manifestSigningPayload(manifest as unknown as Record<string, unknown>)))
  if (!verifyEd25519(key, jws.encodedHeader, payload, jws.signature)) {
    throw new Error('the signature does not verify over the manifest')
  }
  return { kid: header.kid as string, issuedAt: signature.issuedAt as string }
}

const isHttpsUrl = (value: string) => {
  try {
    return new URL(value).protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * Entry Release Coverage: the signed subject names this entry's release. Throws with the first
 * difference. Comparisons are exact, as AI Catalog requires.
 *
 * Stricter than AI Catalog in one point, which a consumer may be: the digest binding is required.
 * A URL-only binding names a location whose content can change, and what this verifier hands on is
 * the agent card's bytes.
 */
export function checkReleaseCoverage(entry: AiCatalogEntry, manifest: TrustManifest): void {
  const subject = manifest.subject
  if (!subject || typeof subject !== 'object') throw new Error('the signed manifest has no subject')
  if (subject.identifier !== entry.identifier) throw new Error('subject.identifier is not the entry identifier')
  if (subject.type !== entry.type) throw new Error('subject.type is not the entry type')
  if (subject.version !== entry.version) {
    throw new Error(
      `subject.version (${subject.version ?? 'absent'}) is not the entry version (${entry.version ?? 'absent'})`
    )
  }
  if (subject.digest !== entry.digest) throw new Error('subject.digest is not the entry digest')
  if (subject.url !== undefined && (!isHttpsUrl(subject.url) || subject.url !== entry.url)) {
    throw new Error('subject.url is not the entry url')
  }
  if (subject.digest === undefined) throw new Error('the release is not bound by a digest')
}

/** Extension Digest Verification for one entry extension, against a manifest whose release coverage holds. */
export function extensionBinding(entry: AiCatalogEntry, manifest: TrustManifest, key: string): ExtensionBinding {
  const digests = manifest.subject?.extensionDigests
  if (digests === undefined) return 'not-selected'
  if (digests === null || typeof digests !== 'object' || Array.isArray(digests)) return 'unverifiable'
  if (!Object.hasOwn(digests, key)) return 'not-selected'
  // A missing member fails the binding; a JSON null is a value.
  if (!entry.extensions || !Object.hasOwn(entry.extensions, key)) return 'unverifiable'

  let canonical: string
  try {
    canonical = canonicalize(entry.extensions[key])
  } catch {
    return 'unverifiable'
  }
  const result = checkDigest(canonical, digests[key])
  return result === 'match' ? 'verified' : result === 'mismatch' ? 'mismatch' : 'unverifiable'
}
