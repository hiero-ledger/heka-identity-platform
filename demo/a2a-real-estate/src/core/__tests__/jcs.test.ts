import { describe, expect, it } from 'vitest'

import { canonicalize, JcsError } from '../jcs'

describe('canonicalize (RFC 8785)', () => {
  it('serializes the RFC’s §3.2.2 example', () => {
    const input = JSON.parse(String.raw`{
      "numbers": [333333333.33333329, 1E30, 4.50, 2e-3, 0.000000000000000000000000001],
      "string": "\u20ac$\u000F\u000aA'\u0042\u0022\u005c\\\"\/",
      "literals": [null, true, false]
    }`)
    expect(canonicalize(input)).toBe(
      String.raw`{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],"string":"€$\u000f\nA'B\"\\\\\"/"}`
    )
  })

  it('sorts members by UTF-16 code units (the RFC’s §3.2.3 example)', () => {
    const input = {
      '\u20ac': 'Euro Sign',
      '\r': 'Carriage Return',
      '\ufb33': 'Hebrew Letter Dalet With Dagesh',
      '1': 'One',
      '\ud83d\ude00': 'Emoji: Grinning Face',
      '\u0080': 'Control',
      '\u00f6': 'Latin Small Letter O With Diaeresis',
    }
    expect(canonicalize(input)).toBe(
      '{"\\r":"Carriage Return","1":"One","\u0080":"Control","\u00f6":"Latin Small Letter O With Diaeresis",' +
        '"\u20ac":"Euro Sign","\ud83d\ude00":"Emoji: Grinning Face","\ufb33":"Hebrew Letter Dalet With Dagesh"}'
    )
  })

  it('writes numbers as ECMAScript does (the RFC’s Appendix B samples)', () => {
    const samples: Array<[number, string]> = [
      [0, '0'],
      [-0, '0'],
      [5e-324, '5e-324'],
      [-1.7976931348623157e308, '-1.7976931348623157e+308'],
      [9007199254740992, '9007199254740992'],
      [295147905179352830000, '295147905179352830000'],
      [1e21, '1e+21'],
      [0.000001, '0.000001'],
      [1e-7, '1e-7'],
    ]
    for (const [number, expected] of samples) expect(canonicalize(number)).toBe(expected)
  })

  it('canonicalizes nested values the same however their members were ordered', () => {
    expect(canonicalize({ b: [{ y: 1, x: 2 }], a: 'z' })).toBe(canonicalize({ a: 'z', b: [{ x: 2, y: 1 }] }))
    expect(canonicalize({ b: [{ y: 1, x: 2 }], a: 'z' })).toBe('{"a":"z","b":[{"x":2,"y":1}]}')
  })

  it.each([
    ['NaN', NaN],
    ['Infinity', Infinity],
    ['a lone high surrogate', 'a\ud800b'],
    ['a lone low surrogate', 'a\udc00b'],
    ['a lone surrogate in a member name', { '\ud800': 1 }],
    ['an undefined member', { a: undefined }],
    ['an array hole', [1, , 3]],
    ['a bigint', 1n],
    ['a Date', new Date(0)],
    ['a Map', new Map()],
  ])('refuses %s, which is not JCS input', (_case, value) => {
    expect(() => canonicalize(value)).toThrow(JcsError)
  })
})
