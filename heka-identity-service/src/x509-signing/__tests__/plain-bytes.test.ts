import { toPlainBytes } from '../plain-bytes'

describe('toPlainBytes', () => {
  test('copies a pooled Node Buffer into an ArrayBuffer of its own', () => {
    // Small Buffers are views into a shared pool: `.buffer` holds other data around them
    const pooled = Buffer.from('certificate bytes')
    expect(pooled.buffer.byteLength).toBeGreaterThan(pooled.length)

    const bytes = toPlainBytes(pooled)

    expect(Buffer.isBuffer(bytes)).toBe(false)
    expect(bytes.byteOffset).toBe(0)
    expect(bytes.buffer.byteLength).toBe(pooled.length)
    expect(Buffer.from(bytes).toString()).toBe('certificate bytes')
  })

  test('returns a copy, not the array it was given', () => {
    const original = new Uint8Array([1, 2, 3])

    const bytes = toPlainBytes(original)
    original[0] = 9

    expect(Array.from(bytes)).toEqual([1, 2, 3])
  })
})
