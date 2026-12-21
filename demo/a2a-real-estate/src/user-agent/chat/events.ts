/**
 * What the chat page shows: one stream of events per chat session, sent by the user's agent as
 * server-sent events. Every event has an `id`; an event with the id of an earlier one replaces it
 * in place (a verification card going from pending to its verdict, the QR card following the
 * wallet), and the page keeps the order of first appearance. `foldEvents` is that rule.
 *
 * Types only, plus the fold: the page imports this file as is.
 */

import type { Agreement } from '../../shared/negotiation'
import type { Listing } from '../../shared/listings'
import type { InTaskOpenId4VpAuthorizationResult, InTaskOpenId4VpRequested } from '../../shared/oid4vp-extension'
import type { Verdict, VerificationEvidence } from '../../core/types'
import type { Criteria } from '../criteria'

interface EventBase {
  id: string
  /** ISO time the event was (last) emitted. */
  at: string
}

export interface UserMessageEvent extends EventBase {
  kind: 'user-message'
  text: string
}

/**
 * The agent's narration; `pending` while it is working on what it announced. With a chat pace, the
 * message first appears `typing`, without text, and its text replaces it in place.
 */
export interface AgentMessageEvent extends EventBase {
  kind: 'agent-message'
  text: string
  pending?: boolean
  typing?: boolean
}

export interface CriteriaEvent extends EventBase {
  kind: 'criteria'
  criteria: Criteria
  /** Who read the task: the language model (validated) or the rule-based reader. */
  readBy: 'llm' | 'rules'
}

/** One registry result: relevance only, never trust (ARD §5.3.2). */
export interface SearchResultView {
  identifier: string
  displayName: string
  publisher: string
  score: number
  source: string
}

export interface SearchEvent extends EventBase {
  kind: 'search'
  query: string
  registry: string
  results: SearchResultView[]
}

/** A verification card: pending, then its verdict with the evidence for the drawer. */
export interface VerificationEvent extends EventBase {
  kind: 'verification'
  identifier: string
  seller: string
  state: 'pending' | 'done'
  verdict?: Verdict | 'UNAVAILABLE'
  evidence?: VerificationEvidence
  auditId?: string
}

export interface ListingView extends Listing {
  matches: boolean
  /** Why a listing does not match; absent for a match. */
  reason?: string
}

/** The houses of the verified sellers, grouped by seller; the user picks one of the matches. */
export interface ListingsEvent extends EventBase {
  kind: 'listings'
  groups: Array<{ seller: string; identifier: string; listings: ListingView[] }>
  /** Verified sellers with no matching house, and why (shown as one line each). */
  withoutMatches: string[]
  /** False once a negotiation is running or done; the pick buttons follow it. */
  pickable: boolean
}

/** One line of a negotiation's timeline. */
export interface NegotiationStep {
  from: 'buyer' | 'seller'
  /** What the line says, for people. */
  text: string
  /** The move it carried, when it carried one. */
  move?: 'open' | 'offer' | 'accept' | 'counter' | 'walk-away'
  amount?: number
  final?: boolean
  /** The A2A task state the seller's message came with (`input-required`, `auth-required`, …). */
  taskState?: string
}

/**
 * A negotiation's timeline. The seller's request for a pre-approval interrupts it: the card closes as
 * `continued` where the QR card follows, and a `continuation` card after the QR card carries the rest,
 * so the chat reads in the order things happened.
 */
export interface NegotiationEvent extends EventBase {
  kind: 'negotiation'
  negotiationId: string
  listing: Pick<Listing, 'id' | 'title' | 'askingPrice' | 'currency'>
  seller: string
  state: 'running' | 'continued' | 'agreed' | 'no-deal' | 'failed' | 'cancelled'
  /** The steps of this card only. */
  steps: NegotiationStep[]
  /** True on the card that continues after the QR card. */
  continuation?: boolean
  /** Whose answer the running timeline waits for; absent while the QR card waits for the user. */
  typing?: 'buyer' | 'seller'
}

/** The QR card: the seller agent's request, and how far the wallet has got with it. */
export interface AuthorizationEvent extends EventBase {
  kind: 'authorization'
  negotiationId: string
  seller: string
  /** The openid4vp:// request the QR code encodes. */
  request: string
  state: 'requested' | 'wallet-fetched' | 'verified' | 'authorized' | 'denied' | 'expired' | 'failed'
  expiresAt?: string
  requested?: InTaskOpenId4VpRequested
  /** The requested credential's name, when this agent knows the type (the buyer's own credential). */
  credentialName?: string
  /** Set once decided. */
  result?: InTaskOpenId4VpAuthorizationResult
  /** `simulated` only when the development holder presented; it is labelled as such everywhere. */
  source?: 'wallet' | 'simulated'
}

/** The final card: the agreed price, and the two ways on. */
export interface AgreementEvent extends EventBase {
  kind: 'agreement'
  negotiationId: string
  agreement: Agreement
  /** False once the user chose one of the two actions. */
  actionable: boolean
}

/** What "Prepare the agreement" produces: a summary, not a legal document. */
export interface AgreementDraftEvent extends EventBase {
  kind: 'agreement-draft'
  negotiationId: string
  agreement: Agreement
}

export interface ErrorEvent extends EventBase {
  kind: 'error'
  message: string
}

export type ChatEvent =
  | UserMessageEvent
  | AgentMessageEvent
  | CriteriaEvent
  | SearchEvent
  | VerificationEvent
  | ListingsEvent
  | NegotiationEvent
  | AuthorizationEvent
  | AgreementEvent
  | AgreementDraftEvent
  | ErrorEvent

/** The page's view of a stream: an event with a known id replaces the earlier one where it stood. */
export function foldEvents(events: ChatEvent[], next: ChatEvent): ChatEvent[] {
  const index = events.findIndex((event) => event.id === next.id)
  if (index < 0) return [...events, next]
  const folded = [...events]
  folded[index] = next
  return folded
}
