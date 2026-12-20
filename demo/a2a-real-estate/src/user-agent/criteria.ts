/**
 * The user's task as criteria, and the listings filter.
 *
 * The task is read into numbers once, at the start: a language model may do the reading, but its
 * answer must pass `validCriteria`, and the rule-based reader is the fallback, so a take reads the
 * same task the same way with or without a model. Everything after that is computed from these
 * numbers, never phrased into them.
 */

import { Listing } from '../shared/listings'

export interface Criteria {
  /** At least this many floors… */
  minFloors: number
  /** …each of at least this area, in m². */
  minFloorArea: number
  /** The price the buyer aims for and the most it will pay, in USD. */
  target: number
  limit: number
}

/** A house asking more than this share of the limit is too far off for a negotiation to close. */
export const ASKING_PRICE_CEILING = 1.25

export type ListingVerdict = { matches: true } | { matches: false; reason: string }

/** Whether a listing fits the criteria, and if not, the first reason it does not. */
export function matchListing(listing: Listing, criteria: Criteria): ListingVerdict {
  const floors = listing.floorAreas.length
  if (floors < criteria.minFloors) {
    return { matches: false, reason: `${floors} floor${floors === 1 ? '' : 's'}, not ${criteria.minFloors}` }
  }
  const small = listing.floorAreas.find((area) => area < criteria.minFloorArea)
  if (small !== undefined)
    return { matches: false, reason: `a floor of ${small} m², under ${criteria.minFloorArea} m²` }
  const ceiling = Math.floor(criteria.limit * ASKING_PRICE_CEILING)
  if (listing.askingPrice > ceiling) {
    const usd = (amount: number) => `${amount.toLocaleString('en-US')} USD`
    return {
      matches: false,
      reason: `asking ${usd(listing.askingPrice)}, too far above the limit ${usd(criteria.limit)}`,
    }
  }
  return { matches: true }
}

/** Criteria whose numbers make sense together; anything else is not used. */
export function validCriteria(value: unknown): value is Criteria {
  const c = value as Partial<Record<keyof Criteria, unknown>> | null
  const positive = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n > 0
  return Boolean(
    c &&
    Number.isInteger(c.minFloors) &&
    positive(c.minFloors) &&
    positive(c.minFloorArea) &&
    positive(c.target) &&
    positive(c.limit) &&
    (c.target as number) <= (c.limit as number)
  )
}

const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5 }

function count(word: string): number {
  return NUMBER_WORDS[word.toLowerCase()] ?? Number(word)
}

/** An amount like `150K$`, `$150,000`, `150 000` or `150k USD`, in USD. */
function amount(text: string | undefined): number | undefined {
  const match = text && /\$?\s*(\d{1,3}(?:[,\s]\d{3})+|\d+(?:\.\d+)?)\s*([kK])?/.exec(text)
  if (!match) return undefined
  const value = Number(match[1].replace(/[,\s]/g, ''))
  return Math.round(match[2] ? value * 1000 : value)
}

/** The rule-based reader: what it cannot find stays out, and the caller asks for it. */
export function readCriteria(text: string): Partial<Criteria> {
  const found: Partial<Criteria> = {}
  const floors = /\b(\d+|one|two|three|four|five)[\s-]*(?:floors?|storeys?|stor(?:y|ies)|levels?)\b/i.exec(text)
  if (floors) found.minFloors = count(floors[1])
  const area = /(\d+(?:\.\d+)?)\s*(?:m²|m2|sq\.?\s*m|square\s+met(?:er|re)s?)/i.exec(text)
  if (area) found.minFloorArea = Number(area[1])
  const target = /\btarget(?:\s+budget|\s+price)?\b[^\d$]{0,20}([$\d][\d.,\s]*[kK]?)/i.exec(text)
  const targetAmount = amount(target?.[1])
  if (targetAmount) found.target = targetAmount
  const limit =
    /\b(?:max(?:imum)?(?:\s+acceptable)?(?:\s+price)?|limit|no more than|at most|up to)\b[^\d$]{0,20}([$\d][\d.,\s]*[kK]?)/i.exec(
      text
    )
  const limitAmount = amount(limit?.[1])
  if (limitAmount) found.limit = limitAmount
  return found
}

export const MISSING_CRITERIA: Record<keyof Criteria, string> = {
  minFloors: 'how many floors',
  minFloorArea: 'the smallest area per floor',
  target: 'your target price',
  limit: 'the most you would pay',
}
