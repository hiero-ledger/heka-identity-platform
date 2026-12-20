/**
 * The listings document a seller publishes at the URL its catalog entry's listings extension names
 * (`LISTINGS_EXTENSION`). The schema is the demo's own: the houses for sale, with what the user's
 * criteria are about (floors and their area, the asking price).
 *
 * The seller signs the URL (through the entry's `extensionDigests`), not the document: listings
 * change while the agent and its card stay the same.
 */

export interface Listing {
  id: string
  title: string
  address: string
  /** Area of each floor in m², ground floor first. */
  floorAreas: number[]
  askingPrice: number
  currency: 'USD'
  description: string
}

export interface ListingsDocument {
  /** The seller's name, for display. */
  seller: string
  updatedAt: string
  listings: Listing[]
}

/** The value of the listings extension in a catalog entry. */
export interface ListingsExtension {
  url: string
}
