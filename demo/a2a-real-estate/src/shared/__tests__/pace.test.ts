import { describe, expect, it } from 'vitest'

import { milliseconds } from '../pace'

describe('milliseconds', () => {
  it('reads a whole number of milliseconds, and 0 when unset', () => {
    expect(milliseconds('PACE', { PACE: '1500' })).toBe(1500)
    expect(milliseconds('PACE', {})).toBe(0)
    expect(milliseconds('PACE', { PACE: '' })).toBe(0)
  })

  it('refuses anything else rather than guess', () => {
    for (const value of ['1.5s', '-1', '2.5', 'fast']) {
      expect(() => milliseconds('PACE', { PACE: value })).toThrow(
        `PACE must be a whole number of milliseconds, not "${value}"`
      )
    }
  })
})
