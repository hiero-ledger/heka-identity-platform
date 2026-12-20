import { createHash } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import { MORTGAGE_VCT } from '../cast'
import { authorizedResult, deniedResult, requestedFromDcql } from '../authorization-result'
import { mortgageDcqlQuery, PresentedCredential } from '../presented-credential'

const BANK_DID = 'did:hedera:testnet:bank_0.0.1'
const HOLDER = 'did:key:z6MkHolder#key-1'
const STATUS_LIST_URL = 'http://localhost:3000/token-status-lists/list-1'

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
const digest = (disclosure: string) => createHash('sha256').update(disclosure, 'ascii').digest('base64url')

/** What readPresentedCredential returns for a mortgage pre-approval, with a real compact token. */
function presentedMortgage(): PresentedCredential {
  const disclosures = [
    b64(['salt-pre', 'pre_approved', true]),
    b64(['salt-lender', 'lender', 'Harbor Bank']),
    b64(['salt-valid', 'valid_until', '2027-06-21']),
  ]
  const status = { status_list: { idx: 3, uri: STATUS_LIST_URL } }
  const payload = {
    vct: MORTGAGE_VCT,
    iss: BANK_DID,
    cnf: { kid: HOLDER },
    status,
    _sd_alg: 'sha-256',
    // The amount is in the credential but not disclosed: its digest only.
    _sd: [...disclosures.map(digest), digest(b64(['salt-amount', 'max_loan_amount', 180000]))],
  }
  const issuerJwt = `${b64({ alg: 'EdDSA' })}.${b64(payload)}.sig`
  const kbJwt = `${b64({ typ: 'kb+jwt' })}.${b64({ aud: 'did:key:verifier' })}.sig`
  return {
    sessionId: 'session-1',
    vct: MORTGAGE_VCT,
    issuer: BANK_DID,
    holder: HOLDER,
    claims: { ...payload, pre_approved: true, lender: 'Harbor Bank', valid_until: '2027-06-21' },
    status,
    vpToken: `${issuerJwt}~${disclosures.join('~')}~${kbJwt}`,
    verifiedAt: '2026-09-28T10:00:00.000Z',
  }
}

const LIVE = {
  uri: STATUS_LIST_URL,
  idx: 3,
  revoked: false,
  checkedAt: '2026-09-28T10:00:01.000Z',
}

describe('requestedFromDcql', () => {
  it('names the type from the vct values and each claim path', () => {
    expect(requestedFromDcql(mortgageDcqlQuery(), 'Show a pre-approved mortgage')).toEqual({
      purpose: 'Show a pre-approved mortgage',
      credentialType: MORTGAGE_VCT,
      claims: ['pre_approved', 'lender', 'valid_until'],
    })
  })
})

describe('authorizedResult', () => {
  it('carries the disclosed claims only, plus issuer, holder, type, status and the token', () => {
    const result = authorizedResult(presentedMortgage(), LIVE)

    expect(result).toMatchObject({
      sessionId: 'session-1',
      outcome: 'authorized',
      claims: { pre_approved: true, lender: 'Harbor Bank', valid_until: '2027-06-21' },
      issuer: BANK_DID,
      holder: HOLDER,
      credentialType: MORTGAGE_VCT,
      status: LIVE,
      verifiedAt: '2026-09-28T10:00:00.000Z',
    })
    expect(Object.keys(result.claims ?? {})).toEqual(['pre_approved', 'lender', 'valid_until'])
    expect(result.vpToken?.startsWith('ey')).toBe(true)
  })
})

describe('deniedResult', () => {
  it('is only the reason when nothing was presented', () => {
    expect(deniedResult('session-1', 'no presentation was received in time')).toEqual({
      sessionId: 'session-1',
      outcome: 'denied',
      reason: 'no presentation was received in time',
    })
  })

  it('keeps whose credential was refused and the failed status check, never the claims', () => {
    const reason = 'the Mortgage Pre-Approval credential has been revoked by its issuer'
    const result = deniedResult('session-1', reason, presentedMortgage(), 'revoked')

    expect(result.claims).toBeUndefined()
    expect(result).toMatchObject({ outcome: 'denied', reason, issuer: BANK_DID, holder: HOLDER })
    expect(result.status).toMatchObject({ uri: STATUS_LIST_URL, idx: 3, revoked: true })
    expect(result.vpToken).toBeTruthy()
  })

  it('reports no status check for a refusal that never read the list', () => {
    const result = deniedResult(
      'session-1',
      'credential issued by x, which this relying party does not trust',
      presentedMortgage(),
      'untrusted-issuer'
    )
    expect(result.status).toBeUndefined()
    expect(result.issuer).toBe(BANK_DID)
  })
})
