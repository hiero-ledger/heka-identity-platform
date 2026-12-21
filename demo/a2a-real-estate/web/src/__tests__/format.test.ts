import { describe, expect, it } from 'vitest'

import type { VerificationEvent } from '../../../src/user-agent/chat/events'
import { LISTINGS_EXTENSION } from '../../../src/core/profiles'
import {
  authorizationProgress,
  checkDetail,
  checkLabel,
  claimLabel,
  claimValue,
  countdown,
  dateOf,
  localDateOf,
  evidenceFacts,
  floorsText,
  qrPath,
  verdictLabel,
  sharedClaimsText,
  verificationReason,
} from '../format'

const REGISTRAR = { name: 'Real Estate Registry', did: 'did:indybesu:testnet:0xregistrar' }

const verification = (overrides: Partial<VerificationEvent>): VerificationEvent => ({
  id: 'verification-0',
  at: '2026-12-20T12:00:00Z',
  kind: 'verification',
  identifier: 'urn:air:maple-homes.example:house-sales:agent',
  seller: 'Maple Homes sales agent',
  state: 'done',
  ...overrides,
})

describe('page helpers', () => {
  it('label verdicts, checks and floors for people', () => {
    expect(verdictLabel('VERIFIED')).toBe('Verified')
    expect(verdictLabel('NO_PUBLISHER_MANIFEST')).toBe('No publisher manifest')
    expect(checkLabel('registration-status')).toBe('Registration status')
    expect(floorsText([82, 78])).toBe('2 floors · 82 + 78 m²')
    expect(floorsText([120])).toBe('1 floor · 120 m²')
  })

  it('say who registered a verified seller, and why a refused one was refused', () => {
    const verified = verification({
      verdict: 'VERIFIED' as VerificationEvent['verdict'],
      evidence: {
        entryIdentifier: 'urn:air:maple-homes.example:house-sales:agent',
        issuer: REGISTRAR.did,
        registration: { legalName: 'Maple Homes Ltd', registrationNumber: 'RE-2026-0142' },
        checks: [],
      },
    })
    expect(verificationReason(verified, REGISTRAR)).toBe(
      'Registered with Real Estate Registry: Maple Homes Ltd, RE-2026-0142'
    )

    const revoked = verification({
      verdict: 'REVOKED' as VerificationEvent['verdict'],
      evidence: {
        entryIdentifier: 'x',
        checks: [],
        failureDetail: 'the registrar has suspended this registration',
      },
    })
    expect(verificationReason(revoked, REGISTRAR)).toBe('the registrar has suspended this registration')
  })

  it('list the evidence facts that are present', () => {
    expect(
      evidenceFacts({
        entryIdentifier: 'urn:air:x.example:a:agent',
        contributor: 'did:indybesu:testnet:0x1',
        linkedOrigin: 'https://x.example',
        status: { uri: 'http://localhost:3100/token-status-lists/1', idx: 3, revoked: true },
        checks: [],
      })
    ).toEqual([
      ['Entry', 'urn:air:x.example:a:agent'],
      ['Contributor DID', 'did:indybesu:testnet:0x1'],
      ['Linked origin', 'https://x.example'],
      ['Status entry', 'index 3 of http://localhost:3100/token-status-lists/1 (revoked)'],
    ])
  })

  it('show the authorization strip up to the latest state, or how it ended', () => {
    expect(authorizationProgress('wallet-fetched').map((step) => step.status)).toEqual([
      'done',
      'current',
      'todo',
      'todo',
    ])
    expect(authorizationProgress('authorized').every((step) => step.status === 'done')).toBe(true)
    expect(authorizationProgress('denied')).toEqual([
      { label: 'Requested', status: 'done' },
      { label: 'Denied', status: 'failed' },
    ])
  })

  it('name the registrar and the listings URL in the evidence, and keep every other detail as is', () => {
    const evidence = {
      entryIdentifier: 'urn:air:x.example:a:agent',
      issuer: REGISTRAR.did,
      extensions: { [LISTINGS_EXTENSION]: 'verified' as const },
      checks: [],
    }
    const passed = (check: 'trusted-issuer' | 'extension-digests' | 'artifact-digest', detail: string) => ({
      check,
      passed: true,
      detail,
    })
    expect(checkDetail(passed('trusted-issuer', `${REGISTRAR.did} is a trusted registrar`), evidence, REGISTRAR)).toBe(
      `Real Estate Registry (${REGISTRAR.did}) is a trusted registrar`
    )
    expect(checkDetail(passed('extension-digests', `signed: ${LISTINGS_EXTENSION}`), evidence, REGISTRAR)).toBe(
      'the listings URL is signed'
    )
    // Another issuer, a failed check, any other check: the engine's own words.
    const other = { ...evidence, issuer: 'did:indybesu:testnet:0xother' }
    expect(checkDetail(passed('trusted-issuer', 'x is a trusted registrar'), other, REGISTRAR)).toBe(
      'x is a trusted registrar'
    )
    expect(checkDetail({ check: 'trusted-issuer', passed: false, detail: 'not trusted' }, evidence, REGISTRAR)).toBe(
      'not trusted'
    )
    expect(checkDetail(passed('artifact-digest', 'the agent card matches'), evidence, REGISTRAR)).toBe(
      'the agent card matches'
    )
  })

  it('word disclosed claims, dates and the time left for people', () => {
    expect(claimLabel('valid_until')).toBe('valid until')
    expect(claimLabel('some_claim')).toBe('some claim')
    expect(claimValue(true)).toBe('yes')
    expect(claimValue('2027-06-21')).toBe('21 Jun 2027')
    expect(dateOf('not a date')).toBe('not a date')
    // In the request's order, whatever order the disclosures came in.
    const disclosed = { valid_until: '2027-06-21', lender: 'Harbor Bank' }
    expect(sharedClaimsText(disclosed, ['lender', 'valid_until'])).toBe('lender Harbor Bank · valid until 21 Jun 2027')
    const now = Date.parse('2026-12-21T10:00:00Z')
    expect(countdown('2026-12-21T10:02:58Z', now)).toBe('2:58')
    expect(countdown('2026-12-21T09:59:00Z', now)).toBe('0:00')
    // The local date, without the time: just after midnight and just before it are the same day.
    expect(localDateOf(new Date(2026, 11, 21, 0, 4).toISOString())).toBe('21 Dec 2026')
    expect(localDateOf(new Date(2026, 11, 21, 23, 59).toISOString())).toBe('21 Dec 2026')
  })

  it('draw the QR code of a request as one path with a quiet zone', () => {
    const { size, path } = qrPath('openid4vp://?client_id=did%3Akey%3Az6Mk&request_uri=http%3A%2F%2Flocalhost%2Fr%2F1')
    expect(size).toBeGreaterThan(25 + 8)
    // The finder pattern's top-left module sits just inside the quiet zone.
    expect(path.startsWith('M4 4h1v1h-1z')).toBe(true)
    expect(qrPath('a').path).not.toBe(qrPath('b').path)
  })
})
