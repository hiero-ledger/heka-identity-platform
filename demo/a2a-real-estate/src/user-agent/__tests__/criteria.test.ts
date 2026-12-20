import { describe, expect, it } from 'vitest'

import { SELLERS } from '../../shared/cast'
import { Criteria, matchListing, readCriteria, validCriteria } from '../criteria'

const DEMO_TASK =
  'Find a house currently for sale with 2 floors, at least 75 square meters each. ' +
  'Negotiate the price: target budget 150K$, max acceptable price 175K$.'

const CRITERIA: Criteria = { minFloors: 2, minFloorArea: 75, target: 150_000, limit: 175_000 }

describe('readCriteria', () => {
  it('reads the demo task', () => {
    expect(readCriteria(DEMO_TASK)).toEqual(CRITERIA)
  })

  it.each([
    [
      'two storeys of 80 m2 or more, target $140,000, no more than $160,000',
      { minFloors: 2, minFloorArea: 80, target: 140_000, limit: 160_000 },
    ],
    [
      '3 levels, 60 sq m each; target price 200k, limit 230k USD',
      { minFloors: 3, minFloorArea: 60, target: 200_000, limit: 230_000 },
    ],
  ])('reads other phrasings: %s', (text, expected) => {
    expect(readCriteria(text)).toEqual(expected)
  })

  it('leaves out what the text does not say', () => {
    expect(readCriteria('a house with 2 floors')).toEqual({ minFloors: 2 })
  })
})

describe('validCriteria', () => {
  it('accepts sensible criteria and refuses the rest', () => {
    expect(validCriteria(CRITERIA)).toBe(true)
    expect(validCriteria({ ...CRITERIA, target: 200_000 })).toBe(false)
    expect(validCriteria({ ...CRITERIA, minFloors: 1.5 })).toBe(false)
    expect(validCriteria({ ...CRITERIA, limit: '175000' })).toBe(false)
    expect(validCriteria(null)).toBe(false)
  })
})

describe('matchListing', () => {
  const verdicts = Object.fromEntries(
    SELLERS.flatMap((seller) => seller.listings).map((listing) => [listing.id, matchListing(listing, CRITERIA)])
  )

  it('keeps the three demo houses, and the suspended seller’s, which verification drops first', () => {
    const matching = Object.entries(verdicts)
      .filter(([, verdict]) => verdict.matches)
      .map(([id]) => id)
    expect(matching).toEqual(['mh-101', 'mh-102', 'rr-201', 'se-401'])
  })

  it('says why each other listing is dropped', () => {
    expect(verdicts['mh-103']).toEqual({ matches: false, reason: '1 floor, not 2' })
    expect(verdicts['rr-202']).toEqual({ matches: false, reason: 'a floor of 48 m², under 75 m²' })
    expect(verdicts['rr-203']).toEqual({
      matches: false,
      reason: 'asking 420,000 USD, too far above the limit 175,000 USD',
    })
    expect(verdicts['cl-301']).toEqual({ matches: false, reason: '1 floor, not 2' })
  })

  it('keeps a house asking up to 125% of the limit', () => {
    const house = { ...SELLERS[0].listings[0], askingPrice: 218_750 }
    expect(matchListing(house, CRITERIA).matches).toBe(true)
    expect(matchListing({ ...house, askingPrice: 218_751 }, CRITERIA).matches).toBe(false)
  })
})
