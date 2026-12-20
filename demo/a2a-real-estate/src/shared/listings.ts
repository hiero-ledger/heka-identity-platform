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

const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''
const isAmount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const isArea = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0

/** Why a listing is not well formed, or undefined when it is. */
function listingProblem(value: unknown): string | undefined {
  const listing = value as Partial<Record<keyof Listing, unknown>> | null
  if (!listing || typeof listing !== 'object' || Array.isArray(listing)) return 'a listing is not an object'
  if (!isText(listing.id)) return 'a listing has no id'
  const name = `listing ${listing.id}`
  if (!isText(listing.title)) return `${name} has no title`
  if (typeof listing.address !== 'string') return `${name} has no address`
  if (!Array.isArray(listing.floorAreas) || !listing.floorAreas.length || !listing.floorAreas.every(isArea)) {
    return `${name} has no floor areas in m²`
  }
  if (!isAmount(listing.askingPrice)) return `${name} has no asking price in whole USD`
  if (listing.currency !== 'USD') return `${name} is not priced in USD`
  if (typeof listing.description !== 'string') return `${name} has no description`
  return undefined
}

/**
 * A listings document read from untrusted JSON. The whole document is refused at the first
 * malformed listing: the criteria filter would otherwise guess what a missing floor or price means,
 * and a pick names listings by id, so ids must be unique.
 */
export function parseListingsDocument(value: unknown): { document: ListingsDocument } | { problem: string } {
  const document = value as Partial<Record<keyof ListingsDocument, unknown>> | null
  if (!document || typeof document !== 'object' || !Array.isArray(document.listings)) {
    return { problem: 'not a listings document with a listings array' }
  }
  const ids = new Set<string>()
  for (const listing of document.listings) {
    const problem = listingProblem(listing)
    if (problem) return { problem }
    const id = (listing as Listing).id
    if (ids.has(id)) return { problem: `listing ${id} appears twice` }
    ids.add(id)
  }
  return {
    document: {
      seller: typeof document.seller === 'string' ? document.seller : '',
      updatedAt: typeof document.updatedAt === 'string' ? document.updatedAt : '',
      // Only the schema's members, so nothing else the seller put in a listing reaches the page.
      listings: (document.listings as Listing[]).map(
        ({ id, title, address, floorAreas, askingPrice, currency, description }) => ({
          id,
          title,
          address,
          floorAreas: [...floorAreas],
          askingPrice,
          currency,
          description,
        })
      ),
    },
  }
}
