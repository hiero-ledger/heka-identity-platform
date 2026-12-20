import { describe, expect, it } from 'vitest'

import type { VerificationEvent } from '../../../src/user-agent/chat/events'
import {
  authorizationProgress,
  checkLabel,
  evidenceFacts,
  floorsText,
  qrPath,
  verdictLabel,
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

  it('draw the QR code of a request as one path with a quiet zone', () => {
    const { size, path } = qrPath('openid4vp://?client_id=did%3Akey%3Az6Mk&request_uri=http%3A%2F%2Flocalhost%2Fr%2F1')
    expect(size).toBeGreaterThan(25 + 8)
    // The finder pattern's top-left module sits just inside the quiet zone.
    expect(path.startsWith('M4 4h1v1h-1z')).toBe(true)
    expect(qrPath('a').path).not.toBe(qrPath('b').path)
  })
})
