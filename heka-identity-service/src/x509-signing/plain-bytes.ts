/**
 * A copy of `bytes` in an `ArrayBuffer` of exactly its own length. The `@owf/x509` family misreads pooled
 * Node Buffers, so every byte array that goes into those packages, also from a callback, is passed as a copy.
 */
export function toPlainBytes(bytes: Uint8Array): Uint8Array {
  return Uint8Array.from(bytes)
}
