/**
 * Digests in AI Catalog's format: `algorithm:hex`, lowercase hex of the hash.
 *
 * What is hashed is the caller's: the exact bytes retrieved for an artifact or attestation, or
 * the UTF-8 JCS form of a JSON value (inline `data`, an entry extension). AI Catalog makes
 * consumers reject algorithms shorter than SHA-256; this accepts the SHA-2 family from SHA-256 up
 * and reports anything else as unsupported rather than as a mismatch.
 */

import { createHash } from 'node:crypto'

import { canonicalize } from './jcs'

const HEX_LENGTH = { sha256: 64, sha384: 96, sha512: 128 } as const
type DigestAlgorithm = keyof typeof HEX_LENGTH

/** `match`, `mismatch`, or `unsupported` for a value that is not a digest this verifier can check. */
export type DigestCheck = 'match' | 'mismatch' | 'unsupported'

function hash(algorithm: DigestAlgorithm, content: string | Uint8Array): string {
  return createHash(algorithm).update(content).digest('hex')
}

/** The digest of exact bytes (a string is hashed as UTF-8). */
export function sha256Digest(content: string | Uint8Array): string {
  return `sha256:${hash('sha256', content)}`
}

/** The digest of a JSON value: SHA-256 over the UTF-8 bytes of its JCS form. Throws a `JcsError` for invalid input. */
export function jcsDigest(value: unknown): string {
  return sha256Digest(canonicalize(value))
}

export function parseDigest(digest: unknown): { algorithm: DigestAlgorithm; hex: string } | undefined {
  if (typeof digest !== 'string') return undefined
  const match = /^(sha256|sha384|sha512):([0-9a-f]+)$/.exec(digest)
  if (!match) return undefined
  const algorithm = match[1] as DigestAlgorithm
  return match[2].length === HEX_LENGTH[algorithm] ? { algorithm, hex: match[2] } : undefined
}

/** Compare content against a digest in AI Catalog's format, with the algorithm the digest names. */
export function checkDigest(content: string | Uint8Array, expected: unknown): DigestCheck {
  const parsed = parseDigest(expected)
  if (!parsed) return 'unsupported'
  return hash(parsed.algorithm, content) === parsed.hex ? 'match' : 'mismatch'
}
