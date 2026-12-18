jest.mock('@credo-ts/core', () => ({
  X509Certificate: {
    fromEncodedCertificate: jest.fn(() => ({
      publicJwk: { toJson: () => ({ kty: 'EC', crv: 'P-256', x: 'x', y: 'y' }) },
      // the trusted list signing usage: the signer of every list here is a list signer
      extendedKeyUsage: ['0.4.0.2231.3.0'],
    })),
  },
}))

import { TrustVerifyAgent } from '../../../src/utils/trust/loteTrustSource'
import {
  awaitTrustSourcesRefreshBeforeOffer,
  bootstrapTrustAnchors,
  summarizeTrustBootstrap,
  TRUST_SOURCES_REFRESH_REUSE_MS,
} from '../../../src/utils/trust/trustBootstrap'
import { trustAnchorStore } from '../../../src/utils/trust/trustAnchorStore'
import { createTrustSourceCache, inMemoryTrustCacheStorage } from '../../../src/utils/trust/trustSourceCache'
import { TrustSourceConfig } from '../../../src/utils/trust/trustSources'

import { buildList, signList } from './loteFixtures'

// The signature is not what these tests are about: the agent below accepts any
const buildJws = (anchors: string[], nextUpdate?: string): string =>
  signList(buildList({ services: anchors.map((certificate) => ({ certificate })), nextUpdate }), {
    x5c: ['LEAF', 'ROOT'],
  })

const agent: TrustVerifyAgent = {
  x509: { validateCertificateChain: jest.fn().mockResolvedValue([]) },
  kms: { verify: jest.fn().mockResolvedValue({ verified: true }) },
}

const URL = 'https://heka.example/trust-list/eaa-providers'
const source: TrustSourceConfig = { id: 'eaa', role: 'credential-issuer', url: URL, pinnedSigners: ['ROOT'] }

const respond = (jws: string): typeof fetch =>
  jest.fn(async () => ({ ok: true, text: async () => jws })) as unknown as typeof fetch
const never: typeof fetch = jest.fn(() => new Promise<Response>(() => undefined)) as unknown as typeof fetch

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse('2026-09-10T12:00:00Z')

describe('bootstrapTrustAnchors', () => {
  beforeEach(() => trustAnchorStore.clear())

  test('no cache: awaits one network refresh, which fills the store and the cache', async () => {
    const cache = createTrustSourceCache(inMemoryTrustCacheStorage())
    const fetchImpl = respond(buildJws(['A1']))

    const result = await bootstrapTrustAnchors(agent, [source], { cache, fetchImpl, now: () => NOW })

    expect(result.refresh).toBe('awaited')
    expect(result.refreshed).toEqual([{ sourceId: 'eaa', ok: true, anchorCount: 1, cached: true }])
    expect(trustAnchorStore.get('eaa')).toEqual(['A1'])
    expect((await cache.read('eaa'))?.fetchedAt).toBe(NOW)
  })

  test('no cache and a hanging network: resolves at the bound, store untouched', async () => {
    const cache = createTrustSourceCache(inMemoryTrustCacheStorage())

    const started = Date.now()
    const result = await bootstrapTrustAnchors(agent, [source], { cache, fetchImpl: never, refreshTimeoutMs: 30 })

    expect(result.refresh).toBe('awaited')
    expect(result.refreshed).toBe('timed-out')
    expect(Date.now() - started).toBeLessThan(1000)
    expect(trustAnchorStore.get('eaa')).toEqual([])
  })

  test('fresh cache: loads it without touching the network', async () => {
    const cache = createTrustSourceCache(inMemoryTrustCacheStorage())
    await cache.write('eaa', { jws: buildJws(['A1'], '2026-09-17T12:00:00Z'), fetchedAt: NOW - DAY / 2 })
    const fetchImpl = respond(buildJws(['A2']))

    const result = await bootstrapTrustAnchors(agent, [source], { cache, fetchImpl, now: () => NOW })

    expect(result.refresh).toBe('none')
    expect(result.loaded).toEqual([
      { sourceId: 'eaa', ok: true, anchorCount: 1, fetchedAt: NOW - DAY / 2, stale: false },
    ])
    expect(trustAnchorStore.get('eaa', NOW)).toEqual(['A1'])
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  test('a cached list past its NextUpdate is not served: the network refresh is awaited', async () => {
    const cache = createTrustSourceCache(inMemoryTrustCacheStorage())
    await cache.write('eaa', { jws: buildJws(['A1'], '2026-09-10T11:00:00Z'), fetchedAt: NOW - DAY / 2 })
    const fetchImpl = respond(buildJws(['A2'], '2026-09-17T12:00:00Z'))

    const result = await bootstrapTrustAnchors(agent, [source], { cache, fetchImpl, now: () => NOW })

    expect(result.loaded).toEqual([{ sourceId: 'eaa', ok: false, reason: 'stale-list' }])
    expect(result.refresh).toBe('awaited')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(trustAnchorStore.get('eaa', NOW)).toEqual(['A2'])
  })

  test('a cache fetched more than a day ago is served and refreshed in the background', async () => {
    const cache = createTrustSourceCache(inMemoryTrustCacheStorage())
    await cache.write('eaa', { jws: buildJws(['A1'], '2026-09-17T12:00:00Z'), fetchedAt: NOW - 2 * DAY })
    const fetchImpl = respond(buildJws(['A2'], '2026-09-17T12:00:00Z'))

    const result = await bootstrapTrustAnchors(agent, [source], { cache, fetchImpl, now: () => NOW })

    expect(result.refresh).toBe('background')
    expect(result.loaded[0]).toMatchObject({ ok: true, stale: true })
    expect(trustAnchorStore.get('eaa', NOW)).toEqual(['A1'])
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(trustAnchorStore.get('eaa', NOW)).toEqual(['A2'])
  })

  test('a tampered cache entry is rejected and evicted, then the network refresh is awaited', async () => {
    const cache = createTrustSourceCache(inMemoryTrustCacheStorage())
    await cache.write('eaa', { jws: buildJws(['EVIL']), fetchedAt: NOW })
    const rejecting: TrustVerifyAgent = {
      x509: agent.x509,
      kms: { verify: jest.fn().mockResolvedValueOnce({ verified: false }).mockResolvedValue({ verified: true }) },
    }

    const fetched = buildJws(['A1'])

    const result = await bootstrapTrustAnchors(rejecting, [source], {
      cache,
      fetchImpl: respond(fetched),
      now: () => NOW,
    })

    expect(result.loaded).toEqual([{ sourceId: 'eaa', ok: false, reason: 'invalid-signature' }])
    expect(result.refresh).toBe('awaited')
    expect(trustAnchorStore.get('eaa')).toEqual(['A1'])
    expect((await cache.read('eaa'))?.jws).toBe(fetched)
  })

  test('sources that cannot be refreshed (no pins) never trigger a network wait', async () => {
    const cache = createTrustSourceCache(inMemoryTrustCacheStorage())
    const fetchImpl = respond(buildJws(['A1']))

    const result = await bootstrapTrustAnchors(agent, [{ ...source, pinnedSigners: [] }], { cache, fetchImpl })

    expect(result).toEqual({ loaded: [{ sourceId: 'eaa', ok: false, reason: 'no-pinned-signers' }], refresh: 'none' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe('awaitTrustSourcesRefreshBeforeOffer', () => {
  const settled = (startedAt: number) => ({ startedAt, done: Promise.resolve([]) })

  test('without a recent refresh: refreshes and waits for it', async () => {
    let finished = false
    const refresh = jest.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
      finished = true
    })

    expect(await awaitTrustSourcesRefreshBeforeOffer(undefined, refresh, { now: () => NOW })).toBe('refreshed')
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(finished).toBe(true)

    // a refresh that started a minute ago or longer is not recent
    expect(
      await awaitTrustSourcesRefreshBeforeOffer(settled(NOW - TRUST_SOURCES_REFRESH_REUSE_MS), refresh, {
        now: () => NOW,
      })
    ).toBe('refreshed')
    expect(refresh).toHaveBeenCalledTimes(2)
  })

  test('skipped within the minute: a refresh that started less than a minute ago is awaited, not repeated', async () => {
    const refresh = jest.fn(async () => undefined)
    let inFlightDone = false
    const inFlight = {
      startedAt: NOW - 10_000,
      done: new Promise((resolve) => setTimeout(resolve, 10)).then(() => (inFlightDone = true)),
    }

    expect(await awaitTrustSourcesRefreshBeforeOffer(settled(NOW - 59_000), refresh, { now: () => NOW })).toBe('reused')
    expect(await awaitTrustSourcesRefreshBeforeOffer(inFlight, refresh, { now: () => NOW })).toBe('reused')
    expect(inFlightDone).toBe(true)
    expect(refresh).not.toHaveBeenCalled()
  })

  test('a refresh that hangs is given up at the bound, and the offer goes on', async () => {
    const started = Date.now()

    const outcome = await awaitTrustSourcesRefreshBeforeOffer(undefined, () => new Promise(() => undefined), {
      timeoutMs: 30,
    })

    expect(outcome).toBe('timed-out')
    expect(Date.now() - started).toBeLessThan(1000)
  })

  test('the bound is the bootstrap bound of 3 s unless given', async () => {
    jest.useFakeTimers()
    try {
      let outcome: string | undefined
      void awaitTrustSourcesRefreshBeforeOffer(undefined, () => new Promise(() => undefined)).then((value) => {
        outcome = value
      })
      await jest.advanceTimersByTimeAsync(2999)
      expect(outcome).toBeUndefined()
      await jest.advanceTimersByTimeAsync(1)
      expect(outcome).toBe('timed-out')
    } finally {
      jest.useRealTimers()
    }
  })

  test('a refresh that fails, or throws, does not fail the offer', async () => {
    expect(await awaitTrustSourcesRefreshBeforeOffer(undefined, () => Promise.reject(new Error('network down')))).toBe(
      'failed'
    )
    expect(
      await awaitTrustSourcesRefreshBeforeOffer(undefined, () => {
        throw new Error('not initialized')
      })
    ).toBe('failed')
  })
})

describe('summarizeTrustBootstrap', () => {
  test('renders one line', () => {
    expect(
      summarizeTrustBootstrap({
        loaded: [
          { sourceId: 'eaa', ok: true, anchorCount: 2, stale: true },
          { sourceId: 'wrpac', ok: false, reason: 'no-cache' },
        ],
        refresh: 'awaited',
        refreshed: [
          { sourceId: 'eaa', ok: true },
          { sourceId: 'wrpac', ok: false, reason: 'http-404' },
        ],
      })
    ).toBe('cache: eaa=2 anchor(s) (stale), wrpac=no-cache; refresh: awaited (1/2 ok)')
  })
})
