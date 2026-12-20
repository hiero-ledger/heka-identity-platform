/**
 * What each seller will accept: the floor and the concession step per listing. Private to the
 * seller agents; the buyer's side sees asking prices and counters only.
 */

import { Seller } from '../shared/cast'
import { Listing } from '../shared/listings'
import { SellerTerms } from '../shared/negotiation'

const TERMS: Record<string, { floor: number; step: number }> = {
  'mh-101': { floor: 168_000, step: 7_000 },
  'mh-102': { floor: 172_000, step: 9_000 },
  'mh-103': { floor: 132_000, step: 5_000 },
  'rr-201': { floor: 163_000, step: 6_000 },
  'rr-202': { floor: 140_000, step: 5_000 },
  'rr-203': { floor: 385_000, step: 12_000 },
  'cl-301': { floor: 148_000, step: 4_000 },
  'cl-302': { floor: 101_000, step: 3_000 },
  'se-401': { floor: 165_000, step: 5_000 },
}

/** The seller's listing and terms for a listing id, or undefined when the seller does not list it. */
export function sellerTerms(seller: Seller, listingId: string): { listing: Listing; terms: SellerTerms } | undefined {
  const listing = seller.listings.find((candidate) => candidate.id === listingId)
  const terms = TERMS[listingId]
  if (!listing || !terms) return undefined
  return { listing, terms: { askingPrice: listing.askingPrice, ...terms } }
}
