/**
 * DIF Well-Known DID Configuration, the two-way link between a publisher's DID and its domain.
 *
 * The DID document names the origin in a `LinkedDomains` service; the origin serves
 * `/.well-known/did-configuration.json` with a Domain Linkage Credential that the DID signed for
 * that origin. The publisher profile requires both directions. The DIF specification leaves the
 * first one optional for a verifier; here it is what says which origin to ask.
 *
 * Only the JWT form of the credential is produced and accepted, signed with EdDSA by an
 * `assertionMethod` key of the DID (DIF: "against key material referenced in the assertionMethod
 * section").
 */

import { assertionKey, DidDocumentJson } from './did-document'
import { decodeJwtPayload, Ed25519Signer, parseCompactJws, signCompactJws, verifyEd25519 } from './jws'
import { DID_CONFIGURATION_CONTEXT, PROFILE_JWS_ALG, VC_V1_CONTEXT } from './profiles'

export interface DidConfiguration {
  '@context': string
  linked_dids: Array<string | Record<string, unknown>>
}

/**
 * The origin among `origins` that is the publisher's: `https://` and the publisher domain, in
 * the origin's own ASCII serialization (lowercase, no port, path or trailing slash). A subdomain
 * or another port is a different origin and does not align, as ARD §4.5.1 has it.
 */
export function publisherOrigin(origins: string[], publisherDomain: string): string | undefined {
  return origins.find((origin) => {
    try {
      const url = new URL(origin)
      return url.origin === origin && url.protocol === 'https:' && url.port === '' && url.hostname === publisherDomain
    } catch {
      return false
    }
  })
}

const seconds = (date: Date) => Math.floor(date.getTime() / 1000)

/** A Domain Linkage Credential in the JWT form, for the origin's DID Configuration. */
export async function createDomainLinkageCredential(options: {
  did: string
  /** `<did>#<fragment>`: an `assertionMethod` key of the DID, which `sign` signs with. */
  kid: string
  origin: string
  notBefore: Date
  expires: Date
  sign: Ed25519Signer
}): Promise<string> {
  const { did, kid, origin, notBefore, expires, sign } = options
  // DIF: the header has `alg` and `kid` only (no `typ`), the payload these five members only.
  const header = { alg: PROFILE_JWS_ALG, kid }
  const payload = {
    exp: seconds(expires),
    iss: did,
    nbf: seconds(notBefore),
    sub: did,
    vc: {
      '@context': [VC_V1_CONTEXT, DID_CONFIGURATION_CONTEXT],
      issuer: did,
      issuanceDate: notBefore.toISOString(),
      expirationDate: expires.toISOString(),
      type: ['VerifiableCredential', 'DomainLinkageCredential'],
      credentialSubject: { id: did, origin },
    },
  }
  return signCompactJws(header, Buffer.from(JSON.stringify(payload), 'utf8'), sign)
}

export function didConfiguration(linkedDids: string[]): DidConfiguration {
  return { '@context': DID_CONFIGURATION_CONTEXT, linked_dids: linkedDids }
}

export type LinkageResult = { linked: true } | { linked: false; reason: string }

const sameMembers = (object: Record<string, unknown>, members: string[]) =>
  Object.keys(object).length === members.length && members.every((member) => member in object)

const isDate = (value: unknown) => typeof value === 'string' && !Number.isNaN(Date.parse(value))

/** Check one JWT Domain Linkage Credential; throws with the reason it is not valid. */
function checkCredential(
  jwt: string,
  options: { did: string; origin: string; didDocument: DidDocumentJson; now: Date; skewSeconds: number }
): void {
  const { did, origin, didDocument, now, skewSeconds } = options
  const parsed = parseCompactJws(jwt, { detached: false })
  const { header } = parsed
  if (!sameMembers(header, ['alg', 'kid'])) throw new Error('the header must hold exactly alg and kid')
  if (header.alg !== PROFILE_JWS_ALG) throw new Error(`alg ${JSON.stringify(header.alg)} is not ${PROFILE_JWS_ALG}`)

  const payload = decodeJwtPayload(parsed)
  if (!sameMembers(payload, ['exp', 'iss', 'nbf', 'sub', 'vc'])) {
    throw new Error('the payload must hold exactly exp, iss, nbf, sub and vc')
  }
  if (payload.iss !== did || payload.sub !== did) throw new Error('iss and sub must both be the DID')

  const vc = payload.vc as Record<string, unknown> | null
  if (!vc || typeof vc !== 'object') throw new Error('vc is not an object')
  if ('id' in vc) throw new Error('a Domain Linkage Credential has no id')
  if ('proof' in vc) throw new Error('the JWT form carries no proof in vc')
  const types = Array.isArray(vc.type) ? vc.type : []
  if (!types.includes('VerifiableCredential') || !types.includes('DomainLinkageCredential')) {
    throw new Error('vc.type is not DomainLinkageCredential')
  }
  const issuer = typeof vc.issuer === 'object' && vc.issuer ? (vc.issuer as { id?: unknown }).id : vc.issuer
  if (issuer !== undefined && issuer !== did) throw new Error('vc.issuer is not the DID')
  if (!isDate(vc.issuanceDate) || !isDate(vc.expirationDate))
    throw new Error('vc needs issuanceDate and expirationDate')
  const subject = vc.credentialSubject as { id?: unknown; origin?: unknown } | undefined
  if (subject?.id !== did) throw new Error('credentialSubject.id is not the DID')
  if (subject.origin !== origin) throw new Error(`credentialSubject.origin is not ${origin}`)

  const at = seconds(now)
  if (typeof payload.nbf !== 'number' || typeof payload.exp !== 'number') throw new Error('nbf and exp must be numbers')
  if (at + skewSeconds < payload.nbf) throw new Error('the credential is not valid yet')
  if (at - skewSeconds >= payload.exp) throw new Error('the credential has expired')

  const key = assertionKey(didDocument, did, header.kid)
  if (!verifyEd25519(key, parsed.encodedHeader, parsed.encodedPayload, parsed.signature)) {
    throw new Error('the signature does not verify')
  }
}

/**
 * Whether a DID Configuration resource, as fetched from `origin`, links `did` to that origin.
 * Credentials of other DIDs are skipped (one origin may link several DIDs); the DID is linked
 * when any one of its credentials is valid.
 */
export function verifyDomainLinkage(
  configuration: unknown,
  options: { did: string; origin: string; didDocument: DidDocumentJson; now: Date; skewSeconds: number }
): LinkageResult {
  const linkedDids = (configuration as { linked_dids?: unknown } | null)?.linked_dids
  if ((configuration as Record<string, unknown> | null)?.['@context'] === undefined || !Array.isArray(linkedDids)) {
    return { linked: false, reason: 'no @context or no linked_dids array' }
  }

  const reasons: string[] = []
  for (const item of linkedDids) {
    // JSON-LD credentials are a format this profile does not accept.
    if (typeof item !== 'string') continue
    try {
      const payload = decodeJwtPayload(parseCompactJws(item, { detached: false }))
      if (payload.iss !== options.did) continue
    } catch {
      continue
    }
    try {
      checkCredential(item, options)
      return { linked: true }
    } catch (error) {
      reasons.push((error as Error).message)
    }
  }
  return reasons.length
    ? { linked: false, reason: `the Domain Linkage Credential of ${options.did} is not valid: ${reasons[0]}` }
    : { linked: false, reason: `no Domain Linkage Credential from ${options.did}` }
}
