/**
 * Seed state, persisted so re-running is idempotent.
 *
 * DIDs and issued registrations are kept, so a re-run republishes without new ledger writes or
 * new credentials; `--reset` is what deliberately starts over. There is one state per ledger
 * (`CHAIN_NETWORK`): DIDs of one ledger mean nothing on the other.
 */

import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { SellerKey } from '../shared/cast'
import { chainNetworkName } from '../shared/chain-network'

export interface SellerIdentity {
  did: string
  /** The signing key in the publishers' store (src/shared/publisher-did.ts). */
  kmsKeyId: string
  verificationMethodId: string
  /** The origin its `LinkedDomains` service names. */
  origin: string
}

export interface Registration {
  /** The registrar's credential as issued, bound to the seller's key; presented anew on every seed. */
  compact: string
  /** Revocation goes through the session: Heka sets the status list entries of what it issued. */
  issuanceSessionId?: string
  /** Set once the registrar has suspended it. */
  suspendedAt?: string
}

export interface SeedState {
  registrarDid?: string
  bankDid?: string
  sellers: Partial<Record<SellerKey, SellerIdentity>>
  registrations: Partial<Record<SellerKey, Registration>>
  mortgageOffer?: string
  seededAt?: string
}

const network = () => chainNetworkName()

/** Resolved per call, from the directory the process (or a test) runs in. */
export function statePath(): string {
  return resolve(process.cwd(), `.seed-state.${network()}.json`)
}

/** The publishers' key store of the run's ledger; `--reset` removes it with the DIDs it holds keys for. */
export function publisherStorePath(): string {
  return resolve(process.cwd(), '.data', network(), 'publishers.db')
}

const empty = (): SeedState => ({ sellers: {}, registrations: {} })

export function loadState(): SeedState {
  const file = statePath()
  if (!existsSync(file)) return empty()
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<SeedState>
    // Defaults after the spread, not before: a file missing a map would otherwise spread
    // `undefined` over the default and every later lookup would throw.
    return { ...parsed, sellers: parsed.sellers ?? {}, registrations: parsed.registrations ?? {} }
  } catch {
    return empty()
  }
}

/**
 * Written to a temp file and renamed: the agents read this file on every decision, and a
 * half-written file parses as "no registrar", which would turn a seed run into spurious denials.
 */
export function saveState(state: SeedState): void {
  const file = statePath()
  const temp = `${file}.tmp`
  writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`)
  renameSync(temp, file)
}

/**
 * What the simulated holder's credential depends on: the bank that issued it. A new bank DID means
 * the held pre-approval names a lender no seller trusts any more.
 */
export function seedFingerprint(state: SeedState): string {
  return state.bankDid ?? ''
}

export function clearState(): void {
  const file = statePath()
  if (existsSync(file)) rmSync(file)
}
