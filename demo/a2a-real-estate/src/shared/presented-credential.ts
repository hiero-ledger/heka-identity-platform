/**
 * What a relying party decides about a presented credential: the part Heka does not do.
 *
 * Heka's verifier confirms a presentation is cryptographically sound (issuer signature, key
 * binding, nonce) and, for an SD-JWT VC, that its token status list entry is still valid: a
 * revoked credential never reaches `ResponseVerified`, the session ends in `Error`. It does not
 * decide whose credentials this relying party accepts or what type it expected, and it does not
 * constrain the issuer at all. The relying party makes those decisions here, against the presented
 * token itself, and requires a status pointer at the issuer's service so the credential can be
 * revoked at all. Nothing is read from the seed state except the trust anchor, and nothing here
 * ever answers "unknown": every failure to evaluate is a refusal with a reason.
 *
 * The seller agents ask for the buyer's mortgage pre-approval: a DCQL query for the bank's `vct`
 * that discloses whether the mortgage is pre-approved, by whom and until when, never the amount.
 */

import { decodeSdJwtPresentation, DecodedSdJwtPresentation, holderBindingOf } from '../core/sd-jwt'
import { TokenStatusClaim } from '../core/types'
import { BANK, MORTGAGE_VCT } from './cast'
import { VerificationSessionRecord } from './identity-service'

export interface PresentedCredential {
  sessionId: string
  vct: string
  issuer: string
  holder?: string
  /** Disclosed and non-selectively-disclosable claims together (pre_approved, lender, status, …). */
  claims: Record<string, unknown>
  status?: TokenStatusClaim
  /** The compact SD-JWT presentation as verified by Heka: the holder's own signature over the claims. */
  vpToken: string
  verifiedAt: string
}

export interface PresentationPolicy {
  trustedIssuers: string[]
  requiredVct: string
  /** Origin of the Identity Service: the issuer's status lists live there and nowhere else. */
  statusListOrigin: string
  /** Human label used in refusal messages, e.g. "Mortgage Pre-Approval". */
  credentialLabel: string
  /**
   * Claims that must be disclosed with exactly this value, e.g. `{ pre_approved: true }`. The type
   * says what kind of credential it is; only the disclosed claim says what it grants.
   */
  requiredClaims: Record<string, unknown>
  /** A disclosed date claim (YYYY-MM-DD) that must not be before `now`, e.g. `valid_until`. */
  validUntilClaim?: string
  now: Date
}

/** The token status list entry of the presented credential, as Heka's verifier checked it. */
export interface StatusCheck {
  /** URL of the status list token. */
  uri: string
  idx: number
  revoked: boolean
  checkedAt: string
}

export type RefusalReason =
  | 'not-verified'
  | 'malformed'
  | 'wrong-type'
  | 'untrusted-issuer'
  | 'wrong-claim'
  | 'expired'
  | 'no-status'
  | 'foreign-status-list'
  | 'status-unavailable'
  | 'revoked'

export class PresentationRefused extends Error {
  /** What was presented, when the refusal came after reading it: for the result the client is told. */
  public presented?: PresentedCredential

  public constructor(
    public readonly reason: RefusalReason,
    message: string
  ) {
    super(message)
    this.name = 'PresentationRefused'
  }
}

const notVerified = (state: string) =>
  new PresentationRefused('not-verified', `no verified presentation yet (session is ${state})`)

const malformed = (detail: string) =>
  new PresentationRefused('malformed', `presentation could not be decoded: ${detail}`)

/** The id of the one credential query the seller agents send; a DCQL response is keyed by it. */
export const MORTGAGE_QUERY_ID = 'mortgage_pre_approval'

/** The claims a seller agent asks the buyer to disclose; the loan amount is not one of them. */
export const MORTGAGE_DISCLOSED_CLAIMS = ['pre_approved', 'lender', 'valid_until'] as const

/** The DCQL query for the buyer's mortgage pre-approval (OID4VP 1.0). */
export function mortgageDcqlQuery() {
  return {
    credentials: [
      {
        id: MORTGAGE_QUERY_ID,
        format: 'dc+sd-jwt' as const,
        meta: { vct_values: [MORTGAGE_VCT] },
        claims: [{ path: ['pre_approved'], values: [true] }, { path: ['lender'] }, { path: ['valid_until'] }] as [
          { path: string[]; values?: unknown[] },
          ...Array<{ path: string[]; values?: unknown[] }>,
        ],
      },
    ],
  }
}

/**
 * The one presentation in a verified response. OID4VP 1.0 with DCQL answers with an object keyed by
 * credential query id; Presentation Exchange with a string or an array. Exactly one credential was
 * asked for, so any other count is refused rather than silently judging whichever came first. Only
 * called once the session is ResponseVerified: a missing token then is a broken response.
 */
function vpTokenOf(session: VerificationSessionRecord): string {
  let raw = session.authorizationResponsePayload?.vp_token
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const entries = Object.entries(raw as Record<string, unknown>)
    if (entries.length !== 1) throw malformed(`expected presentations for one credential query, got ${entries.length}`)
    raw = entries[0][1]
  }
  if (Array.isArray(raw) && raw.length !== 1) {
    throw malformed(`expected exactly one presentation, got ${raw.length}`)
  }
  const compact = Array.isArray(raw) ? raw[0] : raw
  if (typeof compact !== 'string' || !compact) {
    throw malformed('vp_token is missing')
  }
  return compact
}

/**
 * Pure: decode what the session holds. Throws `not-verified` unless the state is ResponseVerified,
 * and `malformed` when a verified session carries no single decodable vp_token.
 */
export function readPresentedCredential(session: VerificationSessionRecord): PresentedCredential {
  if (session.state !== 'ResponseVerified') {
    throw notVerified(session.state)
  }

  const vpToken = vpTokenOf(session)
  let decoded: DecodedSdJwtPresentation
  try {
    decoded = decodeSdJwtPresentation(vpToken)
  } catch (error) {
    // Heka accepted the token, so this should not happen; if it does, it is still a refusal.
    throw malformed((error as Error).message)
  }
  const status = decoded.claims.status as TokenStatusClaim | undefined

  return {
    sessionId: session.id,
    vct: String(decoded.claims.vct ?? ''),
    issuer: String(decoded.issuerJwt.payload.iss ?? ''),
    holder: holderBindingOf(decoded),
    claims: decoded.claims,
    status,
    vpToken,
    verifiedAt: new Date().toISOString(),
  }
}

/** Origin of a status pointer, or undefined when it is not a URL. Exported so refusals can log it. */
export function statusListOriginOf(status: TokenStatusClaim): string | undefined {
  try {
    return new URL(String(status.status_list.uri)).origin
  } catch {
    return undefined
  }
}

const DATE = /^\d{4}-\d{2}-\d{2}$/

/**
 * Policy on a presentation Heka verified, status included. Returns the status entry that was
 * checked; throws a `PresentationRefused` naming why the credential is not accepted.
 */
export function assertPresentedCredentialValid(
  presented: PresentedCredential,
  policy: PresentationPolicy
): StatusCheck {
  if (presented.vct !== policy.requiredVct) {
    throw new PresentationRefused('wrong-type', `credential is not a ${policy.requiredVct}`)
  }
  if (!presented.issuer || !policy.trustedIssuers.includes(presented.issuer)) {
    throw new PresentationRefused(
      'untrusted-issuer',
      `credential issued by ${presented.issuer || '(none)'}, which this relying party does not trust`
    )
  }
  for (const [name, expected] of Object.entries(policy.requiredClaims)) {
    if (presented.claims[name] !== expected) {
      throw new PresentationRefused(
        'wrong-claim',
        `credential claim "${name}" is ${JSON.stringify(presented.claims[name] ?? null)}, expected ${JSON.stringify(expected)}`
      )
    }
  }
  if (policy.validUntilClaim) {
    const validUntil = presented.claims[policy.validUntilClaim]
    // A date claim holds through the end of its day; compare as calendar dates in UTC.
    const today = policy.now.toISOString().slice(0, 10)
    if (typeof validUntil !== 'string' || !DATE.test(validUntil)) {
      throw new PresentationRefused('wrong-claim', `credential claim "${policy.validUntilClaim}" is not a date`)
    }
    if (validUntil < today) {
      throw new PresentationRefused('expired', `the ${policy.credentialLabel} expired on ${validUntil}`)
    }
  }

  const status = presented.status
  if (!status?.status_list) {
    throw new PresentationRefused('no-status', 'credential carries no status pointer and cannot be revoked')
  }

  if (statusListOriginOf(status) !== policy.statusListOrigin) {
    throw new PresentationRefused(
      'foreign-status-list',
      "credential points at a status list outside the issuer's service"
    )
  }

  // Heka's verifier read this entry before it set ResponseVerified, so the credential was live then.
  return { uri: status.status_list.uri, idx: status.status_list.idx, revoked: false, checkedAt: presented.verifiedAt }
}

/**
 * Why Heka's verifier ended a session in `Error`. A revoked credential and an unreadable status list
 * end there, not in `ResponseVerified`; @sd-jwt/sd-jwt-vc words a non-zero entry "Status is not valid".
 */
export function refusalForFailedSession(
  session: VerificationSessionRecord,
  credentialLabel: string
): PresentationRefused {
  const detail = session.errorMessage ?? 'the verifier rejected the presentation'
  if (detail.includes('Status is not valid')) {
    return new PresentationRefused('revoked', `the ${credentialLabel} credential has been revoked by its issuer`)
  }
  if (/status list/i.test(detail)) {
    return new PresentationRefused('status-unavailable', `status list unavailable, refusing to assume valid: ${detail}`)
  }
  return new PresentationRefused('not-verified', `presentation rejected by the verifier: ${detail}`)
}

/**
 * A seller agent's decision on a mortgage pre-approval Heka verified: the lender it trusts, the
 * type, `pre_approved: true`, a `valid_until` not in the past, and the status pointer, judged on
 * the presented token. A refusal carries what was presented, when it was read.
 */
export function evaluateMortgagePresentation(
  session: VerificationSessionRecord,
  deps: {
    /** The bank's DID; undefined when the seed has not run. */
    trustedLender: string | undefined
    statusListOrigin: string
    now: Date
    log: (line: string) => void
  }
): { presented: PresentedCredential; status: StatusCheck } {
  if (!deps.trustedLender) {
    throw new PresentationRefused('untrusted-issuer', 'no trusted lender configured: run `yarn seed`')
  }

  let presented: PresentedCredential | undefined
  try {
    presented = readPresentedCredential(session)
    const status = assertPresentedCredentialValid(presented, {
      trustedIssuers: [deps.trustedLender],
      requiredVct: MORTGAGE_VCT,
      statusListOrigin: deps.statusListOrigin,
      credentialLabel: BANK.credentialName,
      requiredClaims: { pre_approved: true },
      validUntilClaim: 'valid_until',
      now: deps.now,
    })
    deps.log(`status checked by the verifier: index ${status.idx} on ${status.uri} -> live`)
    return { presented, status }
  } catch (error) {
    if (!(error instanceof PresentationRefused)) throw error
    const pointer = presented?.status
    if (error.reason === 'foreign-status-list' && pointer) {
      deps.log(`status list origin ${statusListOriginOf(pointer) ?? '(not a URL)'} is not ${deps.statusListOrigin}`)
    }
    error.presented = presented
    throw error
  }
}
