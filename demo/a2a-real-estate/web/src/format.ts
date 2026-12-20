/**
 * What the chat cards say, computed from the events: pure, so it is tested without a browser.
 */

import qrcode from 'qrcode-generator'

import type { VerificationEvidence } from '../../src/core/types'
import type { AuthorizationEvent, VerificationEvent } from '../../src/user-agent/chat/events'

export const usd = (amount: number) => `${amount.toLocaleString('en-US')} USD`

/** "2 floors · 82 + 78 m²". */
export function floorsText(floorAreas: number[]): string {
  const floors = floorAreas.length
  return `${floors} floor${floors === 1 ? '' : 's'} · ${floorAreas.join(' + ')} m²`
}

/** "VERIFIED" → "Verified", "NO_PUBLISHER_MANIFEST" → "No publisher manifest". */
export function verdictLabel(verdict: string): string {
  const words = verdict.toLowerCase().replace(/_/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export type Tone = 'good' | 'bad' | 'pending' | 'neutral'

export function verificationTone(event: VerificationEvent): Tone {
  if (event.state === 'pending') return 'pending'
  return event.verdict === 'VERIFIED' ? 'good' : 'bad'
}

/** One line under the verdict: who registered the seller, or why it was refused. */
export function verificationReason(event: VerificationEvent, registrar?: { name: string; did?: string }): string {
  if (event.state === 'pending') return 'Reading the publisher’s entry and verifying its attestation…'
  const evidence = event.evidence
  if (event.verdict === 'VERIFIED') {
    const by = registrar && evidence?.issuer === registrar.did ? registrar.name : (evidence?.issuer ?? 'the registrar')
    const registration = [evidence?.registration?.legalName, evidence?.registration?.registrationNumber]
      .filter(Boolean)
      .join(', ')
    return `Registered with ${by}${registration ? `: ${registration}` : ''}`
  }
  return evidence?.failureDetail ?? verdictLabel(event.verdict ?? 'UNAVAILABLE')
}

/** "linked-domain" → "Linked domain". */
export function checkLabel(check: string): string {
  return verdictLabel(check.replace(/-/g, '_')).replace(/\bDid\b/, 'DID')
}

/** The evidence drawer's facts, in the order a reviewer reads them; absent facts are left out. */
export function evidenceFacts(evidence: VerificationEvidence): Array<[string, string]> {
  const facts: Array<[string, string | undefined]> = [
    ['Entry', evidence.entryIdentifier],
    ['Contributor DID', evidence.contributor],
    ['Linked origin', evidence.linkedOrigin],
    ['Signed with', evidence.signatureKid],
    ['Attestation', evidence.attestationUri],
    ['Issuer', evidence.issuer],
    [
      'Registration',
      [evidence.registration?.legalName, evidence.registration?.registrationNumber].filter(Boolean).join(', ') ||
        undefined,
    ],
    [
      'Status entry',
      evidence.status
        ? `index ${evidence.status.idx} of ${evidence.status.uri}${evidence.status.revoked ? ' (revoked)' : ''}`
        : undefined,
    ],
  ]
  return facts.filter((fact): fact is [string, string] => Boolean(fact[1]))
}

export type StepStatus = 'done' | 'current' | 'todo' | 'failed'

const PROGRESS: Array<[AuthorizationEvent['state'], string]> = [
  ['requested', 'Requested'],
  ['wallet-fetched', 'Wallet fetched the request'],
  ['verified', 'Presentation verified'],
  ['authorized', 'Authorized'],
]

const SETTLED_LABELS: Partial<Record<AuthorizationEvent['state'], string>> = {
  denied: 'Denied',
  expired: 'Expired',
  failed: 'Ended without a decision',
}

/**
 * The QR card's strip: requested → wallet fetched → verified → authorized, the latest one reached
 * marked current. A request that ended otherwise shows how: denied, expired, or no decision at all.
 */
export function authorizationProgress(
  state: AuthorizationEvent['state']
): Array<{ label: string; status: StepStatus }> {
  const settled = SETTLED_LABELS[state]
  if (settled) {
    return [
      { label: 'Requested', status: 'done' },
      { label: settled, status: 'failed' },
    ]
  }
  const index = PROGRESS.findIndex(([step]) => step === state)
  return PROGRESS.map(([, label], position) => ({
    label,
    status: position < index || state === 'authorized' ? 'done' : position === index ? 'current' : 'todo',
  }))
}

/** A QR code as one SVG path over a square of `size` modules (the quiet zone included). */
export function qrPath(text: string, quietZone = 4): { size: number; path: string } {
  const code = qrcode(0, 'M')
  code.addData(text)
  code.make()
  const count = code.getModuleCount()
  const parts: string[] = []
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (code.isDark(row, col)) parts.push(`M${col + quietZone} ${row + quietZone}h1v1h-1z`)
    }
  }
  return { size: count + 2 * quietZone, path: parts.join('') }
}

/** A local time for the cards, "12:03:00". */
export function timeOf(iso: string | undefined): string {
  if (!iso) return ''
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleTimeString('en-GB', { hour12: false })
}
