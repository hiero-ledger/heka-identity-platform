/**
 * The price negotiation between the user's agent (the buyer) and a seller agent, over one A2A task.
 *
 * Every turn carries one data part with a `NegotiationMove` (media type `NEGOTIATION_MEDIA_TYPE`),
 * beside a text part for people:
 *
 *   buyer   open {listingId, amount}          starts the task
 *   seller  auth-required                     the mortgage pre-approval (OID4VP In-Task Auth),
 *                                             once per context
 *   seller  input-required: counter {amount, round, final}
 *   buyer   offer {amount} | accept {amount}  accept names the seller's last counter
 *   seller  completed, with the agreement as an artifact, when it takes the buyer's offer or the
 *           buyer accepts its counter
 *   buyer   tasks/cancel                      walks away
 *
 * Both sides are deterministic, so a take can be repeated: the numbers come from here, and a
 * language model may only phrase the text parts.
 */

export const NEGOTIATION_MEDIA_TYPE = 'application/vnd.heka-demo.negotiation+json'
/** Name of the artifact a completed negotiation carries. */
export const AGREEMENT_ARTIFACT = 'agreement'

export type Currency = 'USD'

export type NegotiationMove =
  | { move: 'open'; listingId: string; amount: number; currency: Currency }
  | { move: 'offer'; amount: number; currency: Currency }
  | { move: 'accept'; amount: number; currency: Currency }
  | { move: 'counter'; listingId: string; amount: number; currency: Currency; round: number; final: boolean }

/** The artifact of a completed negotiation: what both agents agreed, for the agreement to be prepared. */
export interface Agreement {
  listingId: string
  title: string
  price: number
  currency: Currency
  seller: string
  /** Who pre-approved the buyer's mortgage, as the presented credential says. */
  lender?: string
  agreedAt: string
}

const MOVES = ['open', 'offer', 'accept', 'counter'] as const

/** A move read from untrusted JSON; undefined for anything else. */
export function parseMove(value: unknown): NegotiationMove | undefined {
  const move = value as Record<string, unknown> | null
  if (!move || typeof move !== 'object' || !MOVES.includes(move.move as (typeof MOVES)[number])) return undefined
  if (typeof move.amount !== 'number' || !Number.isSafeInteger(move.amount) || move.amount <= 0) return undefined
  if (move.currency !== 'USD') return undefined
  if ((move.move === 'open' || move.move === 'counter') && typeof move.listingId !== 'string') return undefined
  if (move.move === 'counter' && (typeof move.round !== 'number' || typeof move.final !== 'boolean')) return undefined
  return move as unknown as NegotiationMove
}

// ---------- Seller ----------

/** What a seller will accept for a listing. The floor is private to the seller agent. */
export interface SellerTerms {
  askingPrice: number
  floor: number
  /** How much each counter comes down. */
  step: number
}

/** The seller's last counter (the asking price before any) and how many counters it made. */
export interface SellerPosition {
  counter: number
  round: number
}

export type SellerDecision =
  { kind: 'deal'; price: number } | { kind: 'counter'; amount: number; round: number; final: boolean }

export function openingPosition(terms: SellerTerms): SellerPosition {
  return { counter: terms.askingPrice, round: 0 }
}

/**
 * The seller's answer to an offer: a deal when the buyer meets the counter or comes within one
 * concession of it, otherwise a counter one step lower, never below the floor. The counter that
 * reaches the floor is final, and so is every one after it.
 */
export function sellerRespond(terms: SellerTerms, position: SellerPosition, offer: number): SellerDecision {
  if (offer >= position.counter) return { kind: 'deal', price: position.counter }
  const next = Math.max(terms.floor, position.counter - terms.step)
  if (offer >= next) return { kind: 'deal', price: offer }
  return { kind: 'counter', amount: next, round: position.round + 1, final: next === terms.floor }
}

// ---------- Buyer ----------

/** The user's terms: a target and a hard limit, from the task; the opening offer and the raise, the agent's. */
export interface BuyerTerms {
  target: number
  limit: number
  opening: number
  step: number
}

export const DEMO_BUYER_TERMS: BuyerTerms = { target: 150_000, limit: 175_000, opening: 140_000, step: 8_000 }

export type BuyerDecision =
  { kind: 'accept'; amount: number } | { kind: 'offer'; amount: number } | { kind: 'walk-away'; reason: string }

/**
 * The buyer's answer to a counter: accept it when it is at or below the target, or within the
 * buyer's next raise; accept a final counter within the limit; otherwise raise by one step, up to
 * the limit, and walk away when the limit is reached or a final counter is above it.
 */
export function buyerRespond(
  terms: BuyerTerms,
  lastOffer: number,
  counter: { amount: number; final: boolean }
): BuyerDecision {
  if (counter.amount <= terms.target) return { kind: 'accept', amount: counter.amount }
  const next = Math.min(terms.limit, lastOffer + terms.step)
  if (counter.amount <= next) return { kind: 'accept', amount: counter.amount }
  if (counter.final) {
    return counter.amount <= terms.limit
      ? { kind: 'accept', amount: counter.amount }
      : { kind: 'walk-away', reason: `the seller's final price ${counter.amount} is above the limit ${terms.limit}` }
  }
  if (lastOffer >= terms.limit) {
    return { kind: 'walk-away', reason: `the seller's counter ${counter.amount} is above the limit ${terms.limit}` }
  }
  return { kind: 'offer', amount: next }
}

/** The whole exchange between the two strategies, for tests and for previewing a listing's outcome. */
export function simulateNegotiation(
  seller: SellerTerms,
  buyer: BuyerTerms,
  maxRounds = 20
): { outcome: 'deal'; price: number; moves: string[] } | { outcome: 'no-deal'; reason: string; moves: string[] } {
  const moves: string[] = [`buyer opens ${buyer.opening}`]
  let position = openingPosition(seller)
  let offer = Math.min(buyer.opening, buyer.limit)
  for (let turn = 0; turn < maxRounds; turn++) {
    const answer = sellerRespond(seller, position, offer)
    if (answer.kind === 'deal') {
      moves.push(`seller takes ${answer.price}`)
      return { outcome: 'deal', price: answer.price, moves }
    }
    moves.push(`seller counters ${answer.amount}${answer.final ? ' (final)' : ''}`)
    position = { counter: answer.amount, round: answer.round }
    const reply = buyerRespond(buyer, offer, answer)
    if (reply.kind === 'accept') {
      moves.push(`buyer accepts ${reply.amount}`)
      return { outcome: 'deal', price: reply.amount, moves }
    }
    if (reply.kind === 'walk-away') {
      moves.push(`buyer walks away: ${reply.reason}`)
      return { outcome: 'no-deal', reason: reply.reason, moves }
    }
    moves.push(`buyer offers ${reply.amount}`)
    offer = reply.amount
  }
  return { outcome: 'no-deal', reason: 'no agreement within the round limit', moves }
}
