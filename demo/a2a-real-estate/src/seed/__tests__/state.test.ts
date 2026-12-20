import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { loadState, saveState, SeedState, seedFingerprint, statePath } from '../state'

describe('seed state', () => {
  let cwd: string

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'seed-state-'))
    // The state path is resolved from the working directory on every call.
    vi.spyOn(process, 'cwd').mockReturnValue(cwd)
    vi.stubEnv('CHAIN_NETWORK', 'indybesu')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  it('keeps one state per ledger', () => {
    expect(statePath()).toBe(join(cwd, '.seed-state.indybesu.json'))
  })

  it('writes atomically: the state reads back and no temp file is left behind', () => {
    const state: SeedState = {
      registrarDid: 'did:x',
      sellers: {},
      registrations: { sunsetEstates: { compact: 'eyJ…~', issuanceSessionId: 'session-1' } },
    }
    saveState(state)

    expect(loadState()).toEqual(state)
    expect(existsSync(`${statePath()}.tmp`)).toBe(false)
  })

  it('reads a file without the maps as empty maps, and an unreadable file as an empty state', () => {
    writeFileSync(statePath(), JSON.stringify({ registrarDid: 'did:x' }))
    expect(loadState()).toEqual({ registrarDid: 'did:x', sellers: {}, registrations: {} })

    writeFileSync(statePath(), '{ not json')
    expect(loadState()).toEqual({ sellers: {}, registrations: {} })
  })

  it('fingerprints what a minted pre-approval depends on: the bank, not the registrar', () => {
    const base: SeedState = { registrarDid: 'did:registrar', bankDid: 'did:bank-a', sellers: {}, registrations: {} }

    expect(seedFingerprint(base)).toBe(seedFingerprint({ ...base, registrarDid: 'did:registrar-b' }))
    expect(seedFingerprint(base)).not.toBe(seedFingerprint({ ...base, bankDid: 'did:bank-b' }))
  })
})
