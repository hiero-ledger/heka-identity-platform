/**
 * Reading a resolved DID document (DID Core JSON) the way the publisher profile requires.
 *
 * One rule covers every signature of the profile (the manifest JWS, the Domain Linkage Credential
 * and the registration presentation's key binding): the key is an Ed25519 verification method
 * that the DID document authorizes under `assertionMethod` and that the DID itself controls. A
 * key that is only in `verificationMethod`, or only under `authentication`, does not sign for
 * the publisher, and neither does a method controlled by another DID.
 *
 * Resolution itself is injected (src/shared/credential-verifier.ts resolves with Credo on the
 * run's ledger), so this module works on plain JSON.
 */

export interface VerificationMethodJson {
  id: string
  type: string
  controller: string
  publicKeyMultibase?: string
  publicKeyBase58?: string
  publicKeyJwk?: Record<string, unknown>
}

export interface ServiceJson {
  id: string
  type: string | string[]
  serviceEndpoint: unknown
}

export interface DidDocumentJson {
  id: string
  verificationMethod?: VerificationMethodJson[]
  assertionMethod?: Array<string | VerificationMethodJson>
  authentication?: Array<string | VerificationMethodJson>
  service?: ServiceJson[]
}

export interface ResolvedDid {
  didDocument: DidDocumentJson
  /** From the resolution metadata; a deactivated DID signs nothing. */
  deactivated?: boolean
}

// DID Core §3.1: did:<method>:<method-specific-id>, without path, query or fragment.
const DID = /^did:([a-z0-9]+):((?:[A-Za-z0-9._-]|%[0-9A-Fa-f]{2})*:)*(?:[A-Za-z0-9._-]|%[0-9A-Fa-f]{2})+$/

/** The method of a DID, or undefined when the value is not a bare DID. */
export function didMethod(value: string): string | undefined {
  return DID.exec(value)?.[1]
}

// ---------- Ed25519 keys ----------

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

export function decodeBase58(value: string): Uint8Array {
  let number = 0n
  for (const character of value) {
    const digit = BASE58_ALPHABET.indexOf(character)
    if (digit < 0) throw new Error('not base58')
    number = number * 58n + BigInt(digit)
  }
  const bytes: number[] = []
  for (; number > 0n; number >>= 8n) bytes.unshift(Number(number & 0xffn))
  // Each leading "1" stands for a leading zero byte.
  const leadingZeros = /^1*/.exec(value)?.[0].length ?? 0
  return Uint8Array.from([...new Array<number>(leadingZeros).fill(0), ...bytes])
}

// The multicodec prefix of an Ed25519 public key (ed25519-pub, 0xed as an unsigned varint).
const ED25519_PUB_PREFIX = [0xed, 0x01]

function fromMultibase(value: unknown): Uint8Array {
  if (typeof value !== 'string' || !value.startsWith('z')) throw new Error('publicKeyMultibase is not base58btc')
  const bytes = decodeBase58(value.slice(1))
  if (bytes.length !== 34 || bytes[0] !== ED25519_PUB_PREFIX[0] || bytes[1] !== ED25519_PUB_PREFIX[1]) {
    throw new Error('publicKeyMultibase is not an Ed25519 public key')
  }
  return bytes.slice(2)
}

function fromJwk(jwk: unknown): Uint8Array {
  const key = jwk as Record<string, unknown> | undefined
  if (!key || key.kty !== 'OKP' || key.crv !== 'Ed25519' || typeof key.x !== 'string') {
    throw new Error('publicKeyJwk is not an Ed25519 key')
  }
  if ('d' in key) throw new Error('publicKeyJwk contains private key material')
  const bytes = Buffer.from(key.x, 'base64url')
  if (bytes.length !== 32 || bytes.toString('base64url') !== key.x)
    throw new Error('publicKeyJwk.x is not an Ed25519 key')
  return Uint8Array.from(bytes)
}

/** The raw 32-byte public key of an Ed25519 verification method, in any of the encodings DID methods use. */
export function ed25519PublicKey(method: VerificationMethodJson): Uint8Array {
  switch (method.type) {
    case 'Ed25519VerificationKey2020':
    case 'Multikey':
      return fromMultibase(method.publicKeyMultibase)
    case 'Ed25519VerificationKey2018': {
      const bytes = typeof method.publicKeyBase58 === 'string' ? decodeBase58(method.publicKeyBase58) : undefined
      if (bytes?.length !== 32) throw new Error('publicKeyBase58 is not an Ed25519 key')
      return bytes
    }
    case 'JsonWebKey2020':
    case 'JsonWebKey':
      return fromJwk(method.publicKeyJwk)
    default:
      throw new Error(`verification method type ${method.type} is not an Ed25519 key type`)
  }
}

/** An Ed25519 key from a JWK, for holder bindings that carry the key itself. */
export function ed25519PublicKeyFromJwk(jwk: unknown): Uint8Array {
  return fromJwk(jwk)
}

// ---------- Key selection ----------

function absolute(id: string, document: DidDocumentJson): string {
  return id.startsWith('#') ? `${document.id}${id}` : id
}

/** The verification methods `assertionMethod` authorizes: embedded ones, and references into `verificationMethod`. */
const list = <T>(value: T[] | undefined): T[] => (Array.isArray(value) ? value : [])

function assertionMethods(document: DidDocumentJson): VerificationMethodJson[] {
  const declared = list(document.verificationMethod).filter((method) => method && typeof method.id === 'string')
  return list(document.assertionMethod).flatMap((item) => {
    if (typeof item !== 'string') {
      return item && typeof item === 'object' && typeof item.id === 'string'
        ? [{ ...item, id: absolute(item.id, document) }]
        : []
    }
    const id = absolute(item, document)
    return declared.filter((method) => absolute(method.id, document) === id).map((method) => ({ ...method, id }))
  })
}

function sameKey(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index])
}

/**
 * The public key a signature names by `kid`: a DID URL of `did` with a fragment, authorized under
 * `assertionMethod` and controlled by `did`. Throws, with the reason, when there is no such key.
 */
export function assertionKey(document: DidDocumentJson, did: string, kid: unknown): Uint8Array {
  if (typeof kid !== 'string' || !kid.startsWith(`${did}#`) || kid.length === did.length + 1) {
    throw new Error(`kid ${JSON.stringify(kid)} is not a key of ${did}`)
  }
  const matches = assertionMethods(document).filter((method) => method.id === kid)
  if (!matches.length) throw new Error(`${kid} is not an assertionMethod of ${did}`)

  const keys = matches.map((method) => {
    if (method.controller !== did) throw new Error(`${kid} is controlled by ${method.controller}, not by ${did}`)
    return ed25519PublicKey(method)
  })
  // The same id listed twice (embedded and referenced) must not stand for two different keys.
  if (keys.some((key) => !sameKey(key, keys[0]))) throw new Error(`${kid} names more than one key`)
  return keys[0]
}

/** Whether `key` is one of the Ed25519 keys `did` authorizes under `assertionMethod`. */
export function isAssertionKey(document: DidDocumentJson, did: string, key: Uint8Array): boolean {
  return assertionMethods(document).some((method) => {
    if (method.controller !== did) return false
    try {
      return sameKey(ed25519PublicKey(method), key)
    } catch {
      return false
    }
  })
}

// ---------- Linked Domains ----------

/** The origins a DID document's `LinkedDomains` services name (DIF Well-Known DID Configuration). */
export function linkedDomainOrigins(document: DidDocumentJson): string[] {
  return list(document.service).flatMap((service) => {
    if (!service || typeof service !== 'object') return []
    const types = Array.isArray(service.type) ? service.type : [service.type]
    if (!types.includes('LinkedDomains')) return []
    const endpoint = service.serviceEndpoint
    if (typeof endpoint === 'string') return [endpoint]
    const origins = (endpoint as { origins?: unknown } | null)?.origins
    return Array.isArray(origins) ? origins.filter((origin): origin is string => typeof origin === 'string') : []
  })
}
