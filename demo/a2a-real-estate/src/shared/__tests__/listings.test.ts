import { describe, expect, it } from 'vitest'

import { sellerByKey } from '../cast'
import { parseListingsDocument } from '../listings'

const listings = sellerByKey('mapleHomes').listings
const document = (items: unknown[]) => ({ seller: 'Maple Homes', updatedAt: '2026-12-20T12:00:00Z', listings: items })

describe('parseListingsDocument', () => {
  it("accepts a seller's document, keeping only the schema's members", () => {
    const parsed = parseListingsDocument(document([{ ...listings[0], script: '<script>' }, listings[1]]))
    expect(parsed).toEqual({ document: document([listings[0], listings[1]]) })
  })

  it.each([
    [null, 'not a listings document with a listings array'],
    [{ listings: 'none' }, 'not a listings document with a listings array'],
    [document([{ ...listings[0], floorAreas: [] }]), 'listing mh-101 has no floor areas in m²'],
    [document([{ ...listings[0], floorAreas: [82, '78'] }]), 'listing mh-101 has no floor areas in m²'],
    [document([{ ...listings[0], askingPrice: 189_000.5 }]), 'listing mh-101 has no asking price in whole USD'],
    [document([{ ...listings[0], currency: 'EUR' }]), 'listing mh-101 is not priced in USD'],
    [document([{ ...listings[0], id: '' }]), 'a listing has no id'],
    [document([listings[0], listings[0]]), 'listing mh-101 appears twice'],
  ])('refuses the whole document for one malformed listing: %#', (value, problem) => {
    expect(parseListingsDocument(value)).toEqual({ problem })
  })
})
