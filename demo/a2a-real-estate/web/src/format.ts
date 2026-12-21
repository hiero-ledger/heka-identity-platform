/**
 * What the chat cards say, computed from the events: pure, so it is tested without a browser.
 */

import qrcode from 'qrcode-generator'

import { LISTINGS_EXTENSION } from '../../src/core/profiles'
import type { EvidenceCheck, VerificationEvidence } from '../../src/core/types'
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
  if (event.state === 'pending') return 'Reading the publisher’s entry and verifying it…'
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

/**
 * A passed check's detail with names a viewer knows: the engine reports the registrar by its DID
 * and an extension by its identifier, the page knows the registrar's name and what the listings
 * extension is.
 */
export function checkDetail(
  check: EvidenceCheck,
  evidence: VerificationEvidence,
  registrar?: { name: string; did?: string }
): string {
  if (!check.passed) return check.detail
  if (check.check === 'trusted-issuer' && registrar?.did && evidence.issuer === registrar.did) {
    return `${registrar.name} (${registrar.did}) is a trusted registrar`
  }
  if (check.check === 'extension-digests' && evidence.extensions?.[LISTINGS_EXTENSION] === 'verified') {
    return 'the listings URL is signed'
  }
  return check.detail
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

/** A claim's name for people: "valid_until" → "valid until". */
export function claimLabel(name: string): string {
  return name.replace(/_/g, ' ')
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/

/** A calendar date, "21 Jun 2027"; the date is the claim's own, not shifted to a time zone. */
export function dateOf(date: string): string {
  const parsed = new Date(`${date}T00:00:00Z`)
  if (!DATE_ONLY.test(date) || Number.isNaN(parsed.getTime())) return date
  return parsed.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
}

/** A disclosed value for people: true → "yes", a date → "21 Jun 2027". */
export function claimValue(value: unknown): string {
  if (value === true) return 'yes'
  if (value === false) return 'no'
  if (typeof value === 'string' && DATE_ONLY.test(value)) return dateOf(value)
  return String(value)
}

/**
 * "pre-approved yes · lender Harbor Bank · valid until 21 Jun 2027", in the order of `order` (the
 * request's claims), so the card reads like what was asked; other claims follow as they came.
 */
export function sharedClaimsText(claims: Record<string, unknown>, order: string[] = []): string {
  const rank = (name: string) => (order.includes(name) ? order.indexOf(name) : order.length)
  return Object.entries(claims)
    .sort(([a], [b]) => rank(a) - rank(b))
    .map(([name, value]) => `${claimLabel(name)} ${claimValue(value)}`)
    .join(' · ')
}

/** Time left until `iso`, "2:58" (minutes and seconds), never below "0:00". */
export function countdown(iso: string, now: number): string {
  const left = Math.max(0, Math.ceil((new Date(iso).getTime() - now) / 1000))
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`
}

/** The local date of a moment, for the cards: "21 Dec 2026". */
export function localDateOf(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}
