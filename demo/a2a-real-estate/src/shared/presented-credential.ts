/**
 * What a relying party decides about a presented credential — the part Heka does not do.
 *
 * Heka's verifier confirms a presentation is cryptographically sound (issuer signature, key
 * binding, nonce) and, for an SD-JWT VC, that its token status list entry is still valid: a
 * revoked credential never reaches `ResponseVerified`, the session ends in `Error`. It does not
 * decide whose credentials this relying party accepts or what type it expected, and it does not
 * constrain the issuer at all. The relying party makes those decisions here, against the presented
 * token itself, and requires a status pointer at the issuer's service so the credential can be
 * revoked at all. Nothing is read from the seed state except the trust anchor, and nothing here
 * ever answers "unknown": every failure to evaluate is a refusal with a reason.
 */

import { decodeSdJwtPresentation, DecodedSdJwtPresentation, holderBindingOf } from '../core/sd-jwt'
import { ROLE_CREDENTIAL_VCT, TokenStatusClaim } from '../core/types'
import { OFFICER_CREDENTIAL } from './demo-config'
import { VerificationSessionRecord } from './identity-service'

export interface PresentedCredential {
  sessionId: string
  vct: string
  issuer: string
  holder?: string
  /** Disclosed and non-selectively-disclosable claims together (role, org, status, …). */
  claims: Record<string, unknown>
  status?: TokenStatusClaim
  /** The compact SD-JWT presentation as verified by Heka — the holder's own signature over the claim. */
  vpToken: string
  verifiedAt: string
}

export interface PresentationPolicy {
  trustedIssuers: string[]
  requiredVct: string
  /** Origin of the Identity Service: the issuer's status lists live there and nowhere else. */
  statusListOrigin: string
  /** Human label used in refusal messages, e.g. "Finance Data Officer". */
  credentialLabel: string
  /**
   * Claims that must be disclosed with exactly this value, e.g. `{ role: 'Finance Data Officer' }`.
   * The type says what kind of credential it is; only the disclosed role says what the holder may do.
   */
  requiredClaims: Record<string, string>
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
  | 'wrong-role'
  | 'no-status'
  | 'foreign-status-list'
  | 'status-unavailable'
  | 'revoked'

export class PresentationRefused extends Error {
  /** What was presented, when the refusal came after reading it — for the result the client is told. */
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

/** Only called once the session is ResponseVerified: a missing token then is a broken response, not "not yet". */
function vpTokenOf(session: VerificationSessionRecord): string {
  const raw = session.authorizationResponsePayload?.vp_token
  // OID4VP allows a single presentation or an array; this demo asks for exactly one credential,
  // so any other count is refused rather than silently judging whichever came first.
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
    // Heka accepted the token, so this should not happen — and if it does, it is still a refusal.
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
        'wrong-role',
        `credential claim "${name}" is "${String(presented.claims[name] ?? '')}", expected "${expected}"`
      )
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

/** The officer credential, disclosing role and organisation only — what both relying parties ask for. */
export function officerPresentationDefinition(purpose: string) {
  return {
    id: 'FinanceDataOfficer',
    name: 'Finance Data Officer',
    purpose,
    input_descriptors: [
      {
        id: 'FinanceDataOfficer',
        name: 'Finance Data Officer credential',
        purpose: 'Confirms the human authorizing this step holds the finance data officer role',
        constraints: {
          limit_disclosure: 'required',
          fields: [
            { path: ['$.vct'], filter: { type: 'string', enum: [ROLE_CREDENTIAL_VCT] } },
            { path: ['$.role'], filter: { type: 'string', enum: [OFFICER_CREDENTIAL.role] } },
            { path: ['$.org'], filter: { type: 'string' } },
          ],
        },
      },
    ],
  }
}

/**
 * The relying party's decision on a presentation Heka verified: issuer, type, role and the status
 * pointer, judged on the presented token. A refusal carries what was presented, when it was read.
 */
export function evaluateOfficerPresentation(
  session: VerificationSessionRecord,
  deps: {
    trustedIssuer: string | undefined
    statusListOrigin: string
    log: (line: string) => void
  }
): { presented: PresentedCredential; status: StatusCheck } {
  if (!deps.trustedIssuer) {
    throw new PresentationRefused('untrusted-issuer', 'no trusted issuer configured — run `yarn seed`')
  }

  let presented: PresentedCredential | undefined
  try {
    presented = readPresentedCredential(session)
    const status = assertPresentedCredentialValid(presented, {
      trustedIssuers: [deps.trustedIssuer],
      requiredVct: ROLE_CREDENTIAL_VCT,
      statusListOrigin: deps.statusListOrigin,
      credentialLabel: OFFICER_CREDENTIAL.role,
      requiredClaims: { role: OFFICER_CREDENTIAL.role },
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
