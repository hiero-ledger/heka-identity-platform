import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { MORTGAGE_VCT } from '../cast'
import { VerificationSessionRecord } from '../identity-service'
import {
  assertPresentedCredentialValid,
  evaluateMortgagePresentation,
  MORTGAGE_QUERY_ID,
  mortgageDcqlQuery,
  PresentationPolicy,
  PresentationRefused,
  readPresentedCredential,
  refusalForFailedSession,
} from '../presented-credential'

const BANK_DID = 'did:hedera:testnet:bank_0.0.1'
const STATUS_LIST_URL = 'http://localhost:3000/token-status-lists/list-1'
const STATUS = { status_list: { idx: 3, uri: STATUS_LIST_URL } }
const NOW = new Date('2026-12-20T12:00:00Z')
const DISCLOSED = { pre_approved: true, lender: 'Harbor Bank', valid_until: '2027-06-21' }

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
const digest = (disclosure: string) => createHash('sha256').update(disclosure, 'ascii').digest('base64url')

/** Build a compact SD-JWT presentation the way an issuer + holder would, minus the signatures. */
function token(overrides: Record<string, unknown> = {}, disclosed: Record<string, unknown> = DISCLOSED) {
  const disclosures = Object.entries(disclosed).map(([name, value]) => b64([`salt-${name}`, name, value]))
  const payload = {
    vct: MORTGAGE_VCT,
    iss: BANK_DID,
    cnf: { kid: 'did:key:z6MkHolder#key-1' },
    status: STATUS,
    _sd_alg: 'sha-256',
    _sd: disclosures.map(digest),
    ...overrides,
  }
  const issuerJwt = `${b64({ alg: 'EdDSA' })}.${b64(payload)}.sig`
  const kbJwt = `${b64({ typ: 'kb+jwt' })}.${b64({ aud: 'did:key:verifier', sd_hash: 'x' })}.sig`
  return `${issuerJwt}~${disclosures.join('~')}~${kbJwt}`
}

/** A verified session with an OID4VP 1.0 DCQL response: vp_token keyed by the credential query id. */
const session = (
  over: Partial<VerificationSessionRecord> = {},
  vpToken: unknown = { [MORTGAGE_QUERY_ID]: [token()] }
): VerificationSessionRecord => ({
  id: 'session-1',
  state: 'ResponseVerified',
  sharedAttributes: { pre_approved: 'ignored' },
  authorizationResponsePayload: { vp_token: vpToken },
  ...over,
})

const policy = (over: Partial<PresentationPolicy> = {}): PresentationPolicy => ({
  trustedIssuers: [BANK_DID],
  requiredVct: MORTGAGE_VCT,
  statusListOrigin: 'http://localhost:3000',
  credentialLabel: 'Mortgage Pre-Approval',
  requiredClaims: { pre_approved: true },
  validUntilClaim: 'valid_until',
  now: NOW,
  ...over,
})

/** The refusal a synchronous call throws. */
const thrown = (call: () => unknown) => {
  try {
    call()
  } catch (error) {
    return error as PresentationRefused
  }
  throw new Error('expected a refusal')
}

describe('mortgageDcqlQuery', () => {
  it('asks for the bank’s credential, pre-approved, with the lender and validity, and not the amount', () => {
    const [credential] = mortgageDcqlQuery().credentials
    expect(credential).toMatchObject({
      id: MORTGAGE_QUERY_ID,
      format: 'dc+sd-jwt',
      meta: { vct_values: [MORTGAGE_VCT] },
    })
    expect(credential.claims).toEqual([
      { path: ['pre_approved'], values: [true] },
      { path: ['lender'] },
      { path: ['valid_until'] },
    ])
  })
})

describe('readPresentedCredential', () => {
  it('reads issuer, type, holder, claims and the status pointer from the vp_token, not from sharedAttributes', () => {
    const presented = readPresentedCredential(session())
    expect(presented).toMatchObject({
      sessionId: 'session-1',
      vct: MORTGAGE_VCT,
      issuer: BANK_DID,
      holder: 'did:key:z6MkHolder#key-1',
      status: STATUS,
    })
    expect(presented.claims.pre_approved).toBe(true)
  })

  it('accepts the Presentation Exchange forms too: a string, or an array of one', () => {
    expect(readPresentedCredential(session({}, token())).vct).toBe(MORTGAGE_VCT)
    expect(readPresentedCredential(session({}, [token()])).vct).toBe(MORTGAGE_VCT)
    expect(readPresentedCredential(session({}, { [MORTGAGE_QUERY_ID]: token() })).vct).toBe(MORTGAGE_VCT)
  })

  it('refuses a session that is not verified', () => {
    const error = thrown(() => readPresentedCredential(session({ state: 'RequestUriRetrieved' })))
    expect(error.reason).toBe('not-verified')
  })

  it('refuses a verified session without a vp_token as malformed', () => {
    const error = thrown(() => readPresentedCredential(session({ authorizationResponsePayload: {} })))
    expect(error.reason).toBe('malformed')
  })

  it('refuses a response with other than one presentation, rather than judging the first', () => {
    for (const vpToken of [
      { [MORTGAGE_QUERY_ID]: [token(), token()] },
      { [MORTGAGE_QUERY_ID]: [] },
      { [MORTGAGE_QUERY_ID]: [token()], other: [token()] },
      {},
      [token(), token()],
    ]) {
      expect(thrown(() => readPresentedCredential(session({}, vpToken))).reason).toBe('malformed')
    }
  })

  it('refuses a vp_token that cannot be decoded, rather than throwing a plain error', () => {
    const error = thrown(() => readPresentedCredential(session({}, { [MORTGAGE_QUERY_ID]: ['not-an-sd-jwt'] })))
    expect(error.reason).toBe('malformed')
  })
})

describe('assertPresentedCredentialValid', () => {
  it('returns the status entry Heka checked for a pre-approval from the trusted lender', () => {
    const status = assertPresentedCredentialValid(readPresentedCredential(session()), policy())
    expect(status).toMatchObject({ uri: STATUS_LIST_URL, idx: 3, revoked: false })
  })

  it('refuses a credential of the wrong type', () => {
    const presented = readPresentedCredential(session({}, token({ vct: 'urn:heka:something-else:v1' })))
    expect(thrown(() => assertPresentedCredentialValid(presented, policy())).reason).toBe('wrong-type')
  })

  it('refuses a lender this seller does not trust', () => {
    const presented = readPresentedCredential(session({}, token({ iss: 'did:hedera:testnet:other_0.0.9' })))
    const error = thrown(() => assertPresentedCredentialValid(presented, policy()))
    expect(error.reason).toBe('untrusted-issuer')
    expect(error.message).toMatch(/did:hedera:testnet:other_0\.0\.9/)
  })

  it('refuses a pre-approval that is not granted, or not disclosed, comparing values exactly', () => {
    for (const pre_approved of [false, 'true', undefined]) {
      const disclosed = { ...DISCLOSED, pre_approved }
      if (pre_approved === undefined) delete (disclosed as Record<string, unknown>).pre_approved
      const presented = readPresentedCredential(session({}, token({}, disclosed)))
      const error = thrown(() => assertPresentedCredentialValid(presented, policy()))
      expect(error.reason).toBe('wrong-claim')
      expect(error.message).toMatch(/"pre_approved"/)
    }
  })

  it('accepts a pre-approval on its last valid day and refuses one past it', () => {
    const lastDay = readPresentedCredential(session({}, token({}, { ...DISCLOSED, valid_until: '2026-12-20' })))
    expect(() => assertPresentedCredentialValid(lastDay, policy())).not.toThrow()

    const expired = readPresentedCredential(session({}, token({}, { ...DISCLOSED, valid_until: '2026-12-19' })))
    const error = thrown(() => assertPresentedCredentialValid(expired, policy()))
    expect(error.reason).toBe('expired')
    expect(error.message).toBe('the Mortgage Pre-Approval expired on 2026-12-19')
  })

  it('refuses a validity that is missing or not a date', () => {
    for (const valid_until of [undefined, '21 June 2027', 20270621]) {
      const disclosed: Record<string, unknown> = { ...DISCLOSED, valid_until }
      if (valid_until === undefined) delete disclosed.valid_until
      const presented = readPresentedCredential(session({}, token({}, disclosed)))
      expect(thrown(() => assertPresentedCredentialValid(presented, policy())).reason).toBe('wrong-claim')
    }
  })

  it('refuses a credential without a status pointer', () => {
    const presented = readPresentedCredential(session({}, token({ status: undefined })))
    expect(thrown(() => assertPresentedCredentialValid(presented, policy())).reason).toBe('no-status')
  })

  it('refuses a status pointer outside the issuer service, or one that is not a URL', () => {
    for (const uri of ['http://evil.example/list', 'not a url']) {
      const presented = readPresentedCredential(session({}, token({ status: { status_list: { idx: 3, uri } } })))
      expect(thrown(() => assertPresentedCredentialValid(presented, policy())).reason).toBe('foreign-status-list')
    }
  })
})

describe('refusalForFailedSession', () => {
  const failed = (errorMessage?: string) => ({ id: 'session-1', state: 'Error', errorMessage })

  it('names a revoked credential with the message the demo shows', () => {
    const refusal = refusalForFailedSession(failed('Status is not valid'), 'Mortgage Pre-Approval')
    expect(refusal.reason).toBe('revoked')
    expect(refusal.message).toBe('the Mortgage Pre-Approval credential has been revoked by its issuer')
  })

  it('names an unreadable status list (fail closed)', () => {
    const refusal = refusalForFailedSession(
      failed('Could not fetch the status list: HTTP 502'),
      'Mortgage Pre-Approval'
    )
    expect(refusal.reason).toBe('status-unavailable')
  })

  it('passes any other verifier error on as not verified, and says so when there is no reason', () => {
    expect(refusalForFailedSession(failed('nonce mismatch'), 'x').message).toBe(
      'presentation rejected by the verifier: nonce mismatch'
    )
    expect(refusalForFailedSession(failed(), 'x').message).toBe(
      'presentation rejected by the verifier: the verifier rejected the presentation'
    )
  })
})

describe('evaluateMortgagePresentation', () => {
  const deps = (over: Partial<Parameters<typeof evaluateMortgagePresentation>[1]> = {}) => ({
    trustedLender: BANK_DID,
    statusListOrigin: 'http://localhost:3000',
    now: NOW,
    log: () => undefined,
    ...over,
  })

  it('returns what was presented and the status entry that was checked', () => {
    const { presented, status } = evaluateMortgagePresentation(session(), deps())
    expect(presented.claims).toMatchObject(DISCLOSED)
    expect(status).toMatchObject({ idx: 3, revoked: false })
  })

  it('refuses when no trusted lender is configured, without reading the presentation', () => {
    const error = thrown(() => evaluateMortgagePresentation(session(), deps({ trustedLender: undefined })))
    expect(error.reason).toBe('untrusted-issuer')
    expect(error.presented).toBeUndefined()
  })

  it('attaches what was presented to a refusal, and logs a foreign status list', () => {
    const lines: string[] = []
    const vpToken = {
      [MORTGAGE_QUERY_ID]: [token({ status: { status_list: { idx: 3, uri: 'http://evil.example/list' } } })],
    }
    const error = thrown(() =>
      evaluateMortgagePresentation(session({}, vpToken), deps({ log: (line) => lines.push(line) }))
    )
    expect(error.reason).toBe('foreign-status-list')
    expect(error.presented?.issuer).toBe(BANK_DID)
    expect(lines.join(' ')).toMatch(/http:\/\/evil\.example is not http:\/\/localhost:3000/)
  })
})

describe('against a real presentation', () => {
  /**
   * Captured from the live Identity Service by `yarn capture:presentation`: a DCQL answer of the
   * simulated holder to a seller agent's request. The decoder tests use the same file.
   */
  const FIXTURE = readFileSync(
    resolve(__dirname, '../../core/__tests__/fixtures/mortgage-presentation.sd-jwt'),
    'utf8'
  ).trim()
  const real = session({}, { [MORTGAGE_QUERY_ID]: [FIXTURE] })
  const presented = readPresentedCredential(real)
  const capturedPolicy = (over: Partial<PresentationPolicy> = {}) =>
    policy({ trustedIssuers: [presented.issuer], statusListOrigin: 'http://localhost:3100', ...over })

  it('accepts the captured pre-approval from the lender that issued it', () => {
    expect(presented.claims).toMatchObject({ pre_approved: true, lender: 'Harbor Bank' })
    expect(assertPresentedCredentialValid(presented, capturedPolicy())).toMatchObject({ revoked: false })
  })

  it('refuses it from a seller that trusts another lender, and after its validity', () => {
    expect(
      thrown(() => assertPresentedCredentialValid(presented, capturedPolicy({ trustedIssuers: [BANK_DID] }))).reason
    ).toBe('untrusted-issuer')
    const later = new Date(`${String(presented.claims.valid_until)}T00:00:00Z`)
    later.setUTCDate(later.getUTCDate() + 1)
    expect(thrown(() => assertPresentedCredentialValid(presented, capturedPolicy({ now: later }))).reason).toBe(
      'expired'
    )
  })
})
