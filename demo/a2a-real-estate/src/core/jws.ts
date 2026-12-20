/**
 * Compact JWS (RFC 7515) with Ed25519 (EdDSA, RFC 8037): the one algorithm of the demo's publisher
 * profile, used for the trust manifest (detached payload, RFC 7515 Appendix F) and the Domain
 * Linkage Credential (a JWT).
 *
 * Signing takes a callback, so the private key stays wherever it lives (the publishers' Credo KMS
 * in the seed, a generated key in tests). Verification takes the raw public key the caller
 * selected from a DID document; choosing that key is the profile's rule, not this module's.
 */

import { createPublicKey, verify } from 'node:crypto'

/** Signs the JWS signing input with an Ed25519 key and returns the 64-byte signature. */
export type Ed25519Signer = (data: Uint8Array) => Promise<Uint8Array>

export function base64url(content: string | Uint8Array): string {
  return Buffer.from(content).toString('base64url')
}

/**
 * Decode one base64url segment, strictly: Node's decoder skips characters outside the alphabet,
 * which would let two different strings carry the same signature.
 */
export function decodeBase64url(segment: string, what: string): Buffer {
  if (!/^[A-Za-z0-9_-]*$/.test(segment)) throw new Error(`${what} is not base64url`)
  const decoded = Buffer.from(segment, 'base64url')
  if (decoded.toString('base64url') !== segment) throw new Error(`${what} is not canonical base64url`)
  return decoded
}

function decodeJsonObject(segment: string, what: string): Record<string, unknown> {
  let value: unknown
  try {
    value = JSON.parse(decodeBase64url(segment, what).toString('utf8'))
  } catch (error) {
    throw new Error(`${what} is not JSON: ${(error as Error).message}`)
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error(`${what} is not a JSON object`)
  return value as Record<string, unknown>
}

async function sign(header: Record<string, unknown>, payload: Uint8Array, signer: Ed25519Signer) {
  const encodedHeader = base64url(JSON.stringify(header))
  const encodedPayload = base64url(payload)
  const signature = await signer(Buffer.from(`${encodedHeader}.${encodedPayload}`, 'ascii'))
  return { encodedHeader, encodedPayload, encodedSignature: base64url(signature) }
}

/** A compact JWS with the payload segment left out: `header..signature`. */
export async function signDetachedJws(
  header: Record<string, unknown>,
  payload: Uint8Array,
  signer: Ed25519Signer
): Promise<string> {
  const { encodedHeader, encodedSignature } = await sign(header, payload, signer)
  return `${encodedHeader}..${encodedSignature}`
}

/** A compact JWS (a JWT when the payload is a claims set). */
export async function signCompactJws(
  header: Record<string, unknown>,
  payload: Uint8Array,
  signer: Ed25519Signer
): Promise<string> {
  const { encodedHeader, encodedPayload, encodedSignature } = await sign(header, payload, signer)
  return `${encodedHeader}.${encodedPayload}.${encodedSignature}`
}

export interface ParsedJws {
  header: Record<string, unknown>
  /** The encoded segments as received: the signing input is rebuilt from these, never re-encoded. */
  encodedHeader: string
  encodedPayload: string
  signature: Buffer
}

/** Split a compact JWS. With `detached`, the payload segment must be empty. */
export function parseCompactJws(jws: unknown, { detached }: { detached: boolean }): ParsedJws {
  if (typeof jws !== 'string') throw new Error('the JWS is not a string')
  const segments = jws.split('.')
  if (segments.length !== 3) throw new Error('a compact JWS has three segments')
  const [encodedHeader, encodedPayload, encodedSignature] = segments
  if (detached && encodedPayload !== '') throw new Error('a detached JWS has an empty payload segment')
  if (!detached && encodedPayload === '') throw new Error('the JWS has no payload')
  const header = decodeJsonObject(encodedHeader, 'the JWS header')
  const signature = decodeBase64url(encodedSignature, 'the JWS signature')
  return { header, encodedHeader, encodedPayload, signature }
}

/** Decode a JWT's payload without verifying it, e.g. to pick the credential to verify out of several. */
export function decodeJwtPayload(parsed: ParsedJws): Record<string, unknown> {
  return decodeJsonObject(parsed.encodedPayload, 'the JWT payload')
}

/** Verify an Ed25519 signature over `encodedHeader.encodedPayload`. */
export function verifyEd25519(
  publicKey: Uint8Array,
  encodedHeader: string,
  encodedPayload: string,
  signature: Uint8Array
): boolean {
  if (publicKey.length !== 32 || signature.length !== 64) return false
  const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: base64url(publicKey) }, format: 'jwk' })
  return verify(null, Buffer.from(`${encodedHeader}.${encodedPayload}`, 'ascii'), key, signature)
}
