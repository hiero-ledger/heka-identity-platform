import { describe, expect, it } from 'vitest'

import { checkDigest, jcsDigest, parseDigest, sha256Digest } from '../digest'

describe('digests in AI Catalog’s format', () => {
  it('writes sha256:<lowercase hex>', () => {
    // The example from AI Catalog's Digest Format section is the SHA-256 of "test".
    expect(sha256Digest('test')).toBe('sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08')
    expect(sha256Digest(Buffer.from('test'))).toBe(sha256Digest('test'))
  })

  it('hashes a JSON value in its JCS form, so member order does not matter', () => {
    expect(jcsDigest({ url: 'https://a.example', n: 1 })).toBe(jcsDigest({ n: 1, url: 'https://a.example' }))
    expect(jcsDigest({ n: 1 })).toBe(sha256Digest('{"n":1}'))
  })

  it('checks exact bytes: a byte-order mark or a trailing newline is a different document', () => {
    const digest = sha256Digest('{"a":1}')
    expect(checkDigest('{"a":1}', digest)).toBe('match')
    expect(checkDigest('{"a":1}\n', digest)).toBe('mismatch')
    expect(checkDigest(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{"a":1}')]), digest)).toBe(
      'mismatch'
    )
  })

  it('checks with the algorithm the digest names, from SHA-256 up', () => {
    const sha512 = `sha512:${'0'.repeat(128)}`
    expect(parseDigest(sha512)).toEqual({ algorithm: 'sha512', hex: '0'.repeat(128) })
    expect(checkDigest('x', sha512)).toBe('mismatch')
  })

  it.each([
    ['an algorithm shorter than SHA-256', `sha1:${'0'.repeat(40)}`],
    ['the SRI form', 'sha256-n4bQgYhMfWWaL+qgxVrQFaO/TxsrC4Is0V1sFbDwCgg='],
    ['uppercase hex', `sha256:${'A'.repeat(64)}`],
    ['a wrong length', `sha256:${'0'.repeat(63)}`],
    ['not a string', 42],
  ])('reports %s as unsupported, not as a mismatch', (_case, digest) => {
    expect(parseDigest(digest)).toBeUndefined()
    expect(checkDigest('test', digest)).toBe('unsupported')
  })
})
