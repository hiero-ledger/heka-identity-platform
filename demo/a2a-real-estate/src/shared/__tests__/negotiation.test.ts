import { describe, expect, it } from 'vitest'

import { sellerTerms } from '../../seller-agent/terms'
import { SELLERS, sellerByKey } from '../cast'
import {
  buyerRespond,
  DEMO_BUYER_TERMS,
  openingPosition,
  parseMove,
  sellerRespond,
  SellerTerms,
  simulateNegotiation,
} from '../negotiation'

const terms = (listingId: string): SellerTerms => {
  const seller = SELLERS.find((candidate) => candidate.listings.some((listing) => listing.id === listingId))
  const found = seller && sellerTerms(seller, listingId)
  if (!found) throw new Error(`no terms for ${listingId}`)
  return found.terms
}

describe('the demo negotiations', () => {
  it.each([
    [
      'mh-101',
      168_000,
      [
        'buyer opens 140000',
        'seller counters 182000',
        'buyer offers 148000',
        'seller counters 175000',
        'buyer offers 156000',
        'seller counters 168000 (final)',
        'buyer accepts 168000',
      ],
    ],
    [
      'mh-102',
      172_000,
      [
        'buyer opens 140000',
        'seller counters 190000',
        'buyer offers 148000',
        'seller counters 181000',
        'buyer offers 156000',
        'seller counters 172000 (final)',
        'buyer accepts 172000',
      ],
    ],
    [
      'rr-201',
      164_000,
      [
        'buyer opens 140000',
        'seller counters 176000',
        'buyer offers 148000',
        'seller counters 170000',
        'buyer offers 156000',
        'seller counters 164000',
        'buyer accepts 164000',
      ],
    ],
  ])('closes %s at the agreed price in three rounds', (listingId, price, moves) => {
    expect(simulateNegotiation(terms(listingId), DEMO_BUYER_TERMS)).toEqual({ outcome: 'deal', price, moves })
  })

  it('has terms for every listing, with the floor below the asking price', () => {
    for (const seller of SELLERS) {
      for (const listing of seller.listings) {
        const found = sellerTerms(seller, listing.id)
        expect(found?.terms.floor).toBeLessThan(listing.askingPrice)
      }
    }
  })

  it('has no terms for a listing of another seller', () => {
    expect(sellerTerms(sellerByKey('mapleHomes'), 'rr-201')).toBeUndefined()
  })
})

describe('sellerRespond', () => {
  const seller: SellerTerms = { askingPrice: 200_000, floor: 180_000, step: 10_000 }

  it('takes an offer that meets its counter at the counter, and one within a concession at the offer', () => {
    expect(sellerRespond(seller, openingPosition(seller), 205_000)).toEqual({ kind: 'deal', price: 200_000 })
    expect(sellerRespond(seller, openingPosition(seller), 192_000)).toEqual({ kind: 'deal', price: 192_000 })
  })

  it('counters one step lower, never below the floor, and the floor is final', () => {
    expect(sellerRespond(seller, openingPosition(seller), 150_000)).toEqual({
      kind: 'counter',
      amount: 190_000,
      round: 1,
      final: false,
    })
    expect(sellerRespond(seller, { counter: 185_000, round: 2 }, 150_000)).toEqual({
      kind: 'counter',
      amount: 180_000,
      round: 3,
      final: true,
    })
    expect(sellerRespond(seller, { counter: 180_000, round: 3 }, 150_000)).toEqual({
      kind: 'counter',
      amount: 180_000,
      round: 4,
      final: true,
    })
  })
})

describe('buyerRespond', () => {
  it('accepts at or below the target, or within its next raise', () => {
    expect(buyerRespond(DEMO_BUYER_TERMS, 140_000, { amount: 150_000, final: false })).toEqual({
      kind: 'accept',
      amount: 150_000,
    })
    expect(buyerRespond(DEMO_BUYER_TERMS, 140_000, { amount: 148_000, final: false })).toEqual({
      kind: 'accept',
      amount: 148_000,
    })
  })

  it('raises by its step up to the limit', () => {
    expect(buyerRespond(DEMO_BUYER_TERMS, 140_000, { amount: 190_000, final: false })).toEqual({
      kind: 'offer',
      amount: 148_000,
    })
    expect(buyerRespond(DEMO_BUYER_TERMS, 170_000, { amount: 190_000, final: false })).toEqual({
      kind: 'offer',
      amount: 175_000,
    })
  })

  it('accepts a final counter within the limit, and walks away from one above it or at its own limit', () => {
    expect(buyerRespond(DEMO_BUYER_TERMS, 156_000, { amount: 175_000, final: true })).toEqual({
      kind: 'accept',
      amount: 175_000,
    })
    expect(buyerRespond(DEMO_BUYER_TERMS, 156_000, { amount: 181_000, final: true })).toMatchObject({
      kind: 'walk-away',
    })
    expect(buyerRespond(DEMO_BUYER_TERMS, 175_000, { amount: 190_000, final: false })).toMatchObject({
      kind: 'walk-away',
    })
  })

  it('ends without a deal when the floor is above the limit', () => {
    const result = simulateNegotiation({ askingPrice: 199_000, floor: 181_000, step: 9_000 }, DEMO_BUYER_TERMS)
    expect(result).toMatchObject({ outcome: 'no-deal' })
    expect(result.moves.at(-1)).toMatch(/walks away/)
  })
})

describe('parseMove', () => {
  it('reads the protocol moves and nothing else', () => {
    expect(parseMove({ move: 'open', listingId: 'mh-101', amount: 140_000, currency: 'USD' })).toBeDefined()
    expect(parseMove({ move: 'accept', amount: 168_000, currency: 'USD' })).toBeDefined()
    expect(
      parseMove({ move: 'counter', listingId: 'mh-101', amount: 1, currency: 'USD', round: 1, final: false })
    ).toBeDefined()
    for (const bad of [
      null,
      'offer',
      { move: 'bribe', amount: 1, currency: 'USD' },
      { move: 'offer', amount: -1, currency: 'USD' },
      { move: 'offer', amount: 1.5, currency: 'USD' },
      { move: 'offer', amount: 1, currency: 'EUR' },
      { move: 'open', amount: 1, currency: 'USD' },
    ]) {
      expect(parseMove(bad)).toBeUndefined()
    }
  })
})
