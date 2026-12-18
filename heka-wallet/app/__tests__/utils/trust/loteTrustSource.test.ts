jest.mock('@credo-ts/core', () => ({
  X509Certificate: {
    fromEncodedCertificate: (certificate: string) =>
      jest.requireActual('./loteFixtures').standInCertificate(certificate),
  },
}))

import {
  loadCachedTrustSource,
  refreshTrustSource,
  refreshTrustSources,
  resetAcceptedSequences,
  TRUST_LIST_STALE_GRACE_MS,
} from '../../../src/utils/trust/loteTrustSource'
import { trustAnchorStore } from '../../../src/utils/trust/trustAnchorStore'
import { createTrustSourceCache, inMemoryTrustCacheStorage } from '../../../src/utils/trust/trustSourceCache'
import { TrustSourceConfig } from '../../../src/utils/trust/trustSources'

import {
  buildList,
  ListOptions,
  nodeCryptoAgent,
  PINNED_LIST_SIGNER,
  SERVICE_STATUS,
  SERVICE_TYPE,
  signList,
  SignOptions,
  TENANT_ISSUER_LEAF,
} from './loteFixtures'

const ANCHOR = 'MIID_ANCHOR'

const buildJws = (list: ListOptions = {}, signing: SignOptions = {}): string => signList(buildList(list), signing)

const jwsResponse = (jws: string): Response => ({ ok: true, text: async () => jws }) as unknown as Response
const notFound = { ok: false, status: 404 } as unknown as Response

/** A fetch stub answering by URL; unknown URLs 404. */
const fetchByUrl = (responses: Record<string, Response | (() => Response)>): typeof fetch =>
  jest.fn(async (input: unknown) => {
    const entry = responses[String(input)]
    return typeof entry === 'function' ? entry() : (entry ?? notFound)
  }) as unknown as typeof fetch

const URL = 'https://heka.example/trust-list/eaa-providers'
const issuerSource: TrustSourceConfig = {
  id: 'heka-eaa-providers',
  role: 'credential-issuer',
  url: URL,
  pinnedSigners: ['ROOT'],
}
const accessSource: TrustSourceConfig = {
  id: 'heka-wrpac-providers',
  role: 'access-certificate-authority',
  url: 'https://heka.example/trust-list/wrpac-providers',
  pinnedSigners: ['ROOT'],
}

const refresh = (source: TrustSourceConfig, jws: string, agent = nodeCryptoAgent()) =>
  refreshTrustSource(agent, source, { fetchImpl: fetchByUrl({ [source.url]: jwsResponse(jws) }) })

const iso = (ms: number) => new Date(ms).toISOString()

beforeEach(() => {
  resetAcceptedSequences()
  trustAnchorStore.clear()
})

describe('reading a list', () => {
  test("accepts the identity service's format: ES256, no typ, x5c with the signer leaf, EAA services", async () => {
    const agent = nodeCryptoAgent()

    const result = await refresh(issuerSource, buildJws(), agent)

    expect(result).toEqual({ sourceId: issuerSource.id, ok: true, anchorCount: 1 })
    expect(trustAnchorStore.get(issuerSource.id)).toEqual([ANCHOR])
    expect(agent.x509.validateCertificateChain).toHaveBeenCalledWith({
      certificateChain: ['LEAF'],
      trustedCertificates: ['ROOT'],
    })
    expect(agent.kms.verify).toHaveBeenCalledWith(expect.objectContaining({ algorithm: 'ES256' }))
  })

  test('accepts a list signed with ES384', async () => {
    const agent = nodeCryptoAgent()

    const result = await refresh(issuerSource, buildJws({}, { alg: 'ES384', x5c: ['LEAF_P384'] }), agent)

    expect(result).toMatchObject({ ok: true, anchorCount: 1 })
    expect(agent.kms.verify).toHaveBeenCalledWith(expect.objectContaining({ algorithm: 'ES384' }))
  })

  test.each([['trustlist+jwt'], ['jwt'], ['anything']])('a typ of %s makes no difference', async (typ) => {
    expect(await refresh(issuerSource, buildJws({}, { typ }))).toMatchObject({ ok: true, anchorCount: 1 })
  })

  test.each([['RS256'], ['ES512'], ['none'], [null]])('refuses a list signed with %s', async (alg) => {
    trustAnchorStore.set(issuerSource.id, ['PRESERVED'])
    const result = await refresh(issuerSource, buildJws({}, { alg }))
    expect(result).toEqual({ sourceId: issuerSource.id, ok: false, reason: 'unsupported-algorithm' })
    expect(trustAnchorStore.get(issuerSource.id)).toEqual(['PRESERVED'])
  })

  test.each([
    ['a header without x5c', null],
    ['an empty x5c', []],
    ['an x5c that is not a list of strings', [1]],
  ])('refuses %s: the signer is found by its chain only', async (_label, x5c) => {
    const result = await refresh(issuerSource, buildJws({}, { x5c, signer: 'LEAF' }))
    expect(result).toEqual({ sourceId: issuerSource.id, ok: false, reason: 'no-x5c' })
  })

  test.each([
    ['not a list', { LoTE: { TrustedEntitiesList: [] } }],
    [
      'a list without NextUpdate',
      { LoTE: { ListAndSchemeInformation: { ...listInformation(), NextUpdate: undefined } } },
    ],
    ['not JSON', 'not json'],
  ])('refuses a payload that is %s, after its signature verified', async (_label, payload) => {
    trustAnchorStore.set(issuerSource.id, ['PRESERVED'])
    const result = await refresh(issuerSource, signList(payload))
    expect(result).toEqual({ sourceId: issuerSource.id, ok: false, reason: 'invalid-lote' })
    expect(trustAnchorStore.get(issuerSource.id)).toEqual(['PRESERVED'])
  })

  test('refuses a list signed with another key than the leaf of its x5c, and a tampered list', async () => {
    trustAnchorStore.set(issuerSource.id, ['PRESERVED'])
    expect(await refresh(issuerSource, buildJws({}, { signer: 'SOMEONE_ELSE' }))).toEqual({
      sourceId: issuerSource.id,
      ok: false,
      reason: 'invalid-signature',
    })

    const [header, , signature] = buildJws().split('.')
    const otherPayload = Buffer.from(JSON.stringify(buildList({ services: [{ certificate: 'MIID_EVIL' }] }))).toString(
      'base64url'
    )
    expect(await refresh(issuerSource, `${header}.${otherPayload}.${signature}`)).toMatchObject({
      ok: false,
      reason: 'invalid-signature',
    })
    expect(trustAnchorStore.get(issuerSource.id)).toEqual(['PRESERVED'])
  })

  test('surfaces a chain-validation failure and leaves the anchors untouched', async () => {
    trustAnchorStore.set(issuerSource.id, ['PRESERVED'])
    const agent = nodeCryptoAgent({ validate: jest.fn().mockRejectedValue(new Error('untrusted chain')) })
    const result = await refresh(issuerSource, buildJws(), agent)
    expect(result).toEqual({ sourceId: issuerSource.id, ok: false, reason: 'untrusted chain' })
    expect(trustAnchorStore.get(issuerSource.id)).toEqual(['PRESERVED'])
  })

  describe('which services give anchors', () => {
    // One service of every type, its certificate named after the type
    const everyType = buildJws({
      services: [
        { certificate: 'PID', type: SERVICE_TYPE.pidIssuance },
        { certificate: 'PUB_EAA', type: SERVICE_TYPE.pubEaaIssuance },
        { certificate: 'EAA', type: SERVICE_TYPE.eaa },
        { certificate: 'WRPAC', type: SERVICE_TYPE.wrpacIssuance },
        { certificate: 'EAA_ISSUANCE', type: SERVICE_TYPE.eaaIssuance },
        { certificate: 'UNTYPED', type: null },
      ],
    })

    test('a credential-issuer source: PID, PubEAA and EAA providers only', async () => {
      await refresh(issuerSource, everyType)
      expect(trustAnchorStore.get(issuerSource.id)).toEqual(['PID', 'PUB_EAA', 'EAA'])
    })

    test('an access-certificate source: WRPAC providers only', async () => {
      await refresh(accessSource, everyType)
      expect(trustAnchorStore.get(accessSource.id)).toEqual(['WRPAC'])
    })

    test('a service counts without a status or with one ending in /granted or /notified', async () => {
      const jws = buildJws({
        services: [
          { certificate: 'NO_STATUS', status: null },
          { certificate: 'GRANTED', status: SERVICE_STATUS.granted },
          { certificate: 'NOTIFIED', status: SERVICE_STATUS.notified },
          { certificate: 'WITHDRAWN', status: SERVICE_STATUS.withdrawn },
        ],
      })
      const result = await refresh(issuerSource, jws)
      expect(result).toMatchObject({ ok: true, anchorCount: 3 })
      expect(trustAnchorStore.get(issuerSource.id)).toEqual(['NO_STATUS', 'GRANTED', 'NOTIFIED'])
    })
  })
})

describe('only a list signer signs a list', () => {
  const NOW = Date.parse('2026-09-10T12:00:00Z')
  const DAY_S = 24 * 60 * 60

  /**
   * The issuer-signed part of an `x5c` SD-JWT VC whose claims are a list: the service root that the default sources
   * pin also issues every tenant's SD-JWT VC issuer certificate, and a tenant can have the service sign any claims.
   * A list without entities and with the largest sequence number would take every anchor away and shut the genuine
   * lists out for good.
   */
  const forgedList = (): string =>
    signList(
      {
        ...buildList({ services: [], sequenceNumber: 2147483647 }),
        vct: 'https://heka.example/vct/anything',
        iss: 'https://heka.example/oid4vci/issuer-1',
        iat: NOW / 1000,
        exp: NOW / 1000 + 365 * DAY_S,
        cnf: {
          jwk: {
            kty: 'EC',
            crv: 'P-256',
            x: 'f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU',
            y: 'x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0',
          },
        },
        _sd_alg: 'sha-256',
      },
      { typ: 'dc+sd-jwt', x5c: [TENANT_ISSUER_LEAF] }
    )

  const refreshAt = (jws: string, cache?: ReturnType<typeof createTrustSourceCache>, agent = nodeCryptoAgent()) =>
    refreshTrustSource(agent, issuerSource, {
      fetchImpl: fetchByUrl({ [URL]: jwsResponse(jws) }),
      now: () => NOW,
      ...(cache ? { cache } : {}),
    })

  test('refuses a list whose signer only chains to the pinned root; the anchors and the cache stay, and the next genuine list is accepted', async () => {
    const cache = createTrustSourceCache(inMemoryTrustCacheStorage())
    const genuine = buildJws({ sequenceNumber: 5 })
    expect(await refreshAt(genuine, cache)).toMatchObject({ ok: true, anchorCount: 1 })
    const agent = nodeCryptoAgent()

    const result = await refreshAt(forgedList(), cache, agent)

    expect(result).toEqual({ sourceId: issuerSource.id, ok: false, reason: 'not-a-list-signer' })
    // the chain itself was valid: the signer is refused for what it is
    expect(agent.x509.validateCertificateChain).toHaveBeenCalledWith({
      certificateChain: [TENANT_ISSUER_LEAF],
      trustedCertificates: ['ROOT'],
    })
    expect(trustAnchorStore.get(issuerSource.id)).toEqual([ANCHOR])
    expect(await cache.read(issuerSource.id)).toMatchObject({ jws: genuine, sequenceNumber: 5 })

    expect(await refreshAt(buildJws({ sequenceNumber: 6 }), cache)).toMatchObject({ ok: true, anchorCount: 1 })
    expect(trustAnchorStore.get(issuerSource.id)).toEqual([ANCHOR])
  })

  test('the same refusal when the forged list comes from the on-device cache', async () => {
    const cache = createTrustSourceCache(inMemoryTrustCacheStorage())
    trustAnchorStore.set(issuerSource.id, ['PRESERVED'])
    await cache.write(issuerSource.id, { jws: forgedList(), fetchedAt: NOW, sequenceNumber: 2147483647 })

    const result = await loadCachedTrustSource(nodeCryptoAgent(), issuerSource, cache, () => NOW)

    expect(result).toEqual({ sourceId: issuerSource.id, ok: false, reason: 'not-a-list-signer' })
    expect(trustAnchorStore.get(issuerSource.id)).toEqual(['PRESERVED'])
    expect(await cache.read(issuerSource.id)).toBeUndefined()
    // its sequence number is no replay baseline
    expect(await refreshAt(buildJws({ sequenceNumber: 1 }), cache)).toMatchObject({ ok: true, anchorCount: 1 })
  })

  test('refuses a followed list whose signer only chains to the pointer pins', async () => {
    const POINTER_URL = 'https://other.example/lote'
    const primary = buildJws({ pointers: [{ location: POINTER_URL, signers: ['OTHER_ROOT'] }] })
    const pointed = buildJws({ services: [{ certificate: 'MIID_POINTED' }] }, { x5c: [TENANT_ISSUER_LEAF] })

    const result = await refreshTrustSource(
      nodeCryptoAgent(),
      { ...issuerSource, followPointers: true },
      { fetchImpl: fetchByUrl({ [URL]: jwsResponse(primary), [POINTER_URL]: jwsResponse(pointed) }), now: () => NOW }
    )

    expect(result).toMatchObject({
      ok: true,
      anchorCount: 1,
      pointers: [{ location: POINTER_URL, ok: false, reason: 'not-a-list-signer' }],
    })
    expect(trustAnchorStore.get(issuerSource.id)).toEqual([ANCHOR])
  })

  test('accepts a list from a signer with the trusted list signing usage under the pinned root', async () => {
    expect(await refreshAt(buildJws({}, { x5c: ['LIST_SIGNER'] }))).toMatchObject({ ok: true, anchorCount: 1 })
  })

  test('accepts a list from a signer that is itself pinned, without the usage', async () => {
    const pinnedSource: TrustSourceConfig = { ...issuerSource, pinnedSigners: ['ROOT', PINNED_LIST_SIGNER] }

    const result = await refreshTrustSource(nodeCryptoAgent(), pinnedSource, {
      fetchImpl: fetchByUrl({ [URL]: jwsResponse(buildJws({}, { x5c: [PINNED_LIST_SIGNER] })) }),
      now: () => NOW,
    })

    expect(result).toMatchObject({ ok: true, anchorCount: 1 })
    // the same source still refuses a leaf without the usage that is not pinned itself
    expect(
      await refreshTrustSource(nodeCryptoAgent(), pinnedSource, {
        fetchImpl: fetchByUrl({ [URL]: jwsResponse(buildJws({}, { x5c: [TENANT_ISSUER_LEAF] })) }),
        now: () => NOW,
      })
    ).toMatchObject({ ok: false, reason: 'not-a-list-signer' })
  })
})

describe('freshness and replay', () => {
  const NOW = Date.parse('2026-09-10T12:00:00Z')
  const refreshAt = (jws: string, cache?: ReturnType<typeof createTrustSourceCache>) =>
    refreshTrustSource(nodeCryptoAgent(), issuerSource, {
      fetchImpl: fetchByUrl({ [URL]: jwsResponse(jws) }),
      now: () => NOW,
      ...(cache ? { cache } : {}),
    })

  test('a list past its NextUpdate is rejected; the anchors and the cache stay untouched', async () => {
    trustAnchorStore.set(issuerSource.id, ['MIID_OLD'])
    const cache = createTrustSourceCache(inMemoryTrustCacheStorage())
    await cache.write(issuerSource.id, { jws: 'OLD', fetchedAt: 1 })

    const result = await refreshAt(buildJws({ nextUpdate: iso(NOW - 60 * 60 * 1000) }), cache)

    expect(result).toEqual({ sourceId: issuerSource.id, ok: false, reason: 'stale-list' })
    expect(trustAnchorStore.get(issuerSource.id)).toEqual(['MIID_OLD'])
    expect((await cache.read(issuerSource.id))?.fetchedAt).toBe(1)
  })

  test('a NextUpdate that passed within the grace window is still accepted', async () => {
    const result = await refreshAt(buildJws({ nextUpdate: iso(NOW - 2 * 60 * 1000) }))
    expect(result).toMatchObject({ ok: true, anchorCount: 1 })
  })

  test('a lower LoTESequenceNumber than the last accepted one is a replay and is rejected; equal or higher is accepted', async () => {
    expect(await refreshAt(buildJws({ sequenceNumber: 5 }))).toMatchObject({ ok: true })
    trustAnchorStore.set(issuerSource.id, ['MIID_CURRENT'])

    expect(await refreshAt(buildJws({ services: [{ certificate: 'MIID_REPLAYED' }], sequenceNumber: 4 }))).toEqual({
      sourceId: issuerSource.id,
      ok: false,
      reason: 'sequence-regression',
    })
    expect(trustAnchorStore.get(issuerSource.id)).toEqual(['MIID_CURRENT'])

    expect(await refreshAt(buildJws({ sequenceNumber: 5 }))).toMatchObject({ ok: true })
    expect(await refreshAt(buildJws({ sequenceNumber: 6 }))).toMatchObject({ ok: true })
  })

  test('the accepted sequence is persisted in the cache and seeds the replay baseline of a fresh runtime', async () => {
    const cache = createTrustSourceCache(inMemoryTrustCacheStorage())
    await refreshAt(buildJws({ sequenceNumber: 7 }), cache)
    expect((await cache.read(issuerSource.id))?.sequenceNumber).toBe(7)

    // a new runtime (the DC API overlay): no memory, only the cache
    resetAcceptedSequences()
    expect(await refreshAt(buildJws({ sequenceNumber: 6 }), cache)).toMatchObject({
      ok: false,
      reason: 'sequence-regression',
    })

    // loading the cache also seeds the baseline, even when no cache is passed to the later refresh
    resetAcceptedSequences()
    await loadCachedTrustSource(nodeCryptoAgent(), issuerSource, cache, () => NOW)
    expect(await refreshAt(buildJws({ sequenceNumber: 6 }))).toMatchObject({
      ok: false,
      reason: 'sequence-regression',
    })
  })

  test('a followed pointer list that is stale fails that pointer only', async () => {
    const POINTER_URL = 'https://other.example/lote'
    const primary = buildJws({ pointers: [{ location: POINTER_URL, signers: ['OTHER_ROOT'] }] })
    const stalePointed = buildJws({
      services: [{ certificate: 'MIID_POINTED' }],
      nextUpdate: iso(NOW - 60 * 60 * 1000),
    })
    const result = await refreshTrustSource(
      nodeCryptoAgent(),
      { ...issuerSource, followPointers: true },
      {
        fetchImpl: fetchByUrl({ [URL]: jwsResponse(primary), [POINTER_URL]: jwsResponse(stalePointed) }),
        now: () => NOW,
      }
    )
    expect(result).toMatchObject({
      ok: true,
      anchorCount: 1,
      pointers: [{ location: POINTER_URL, ok: false, reason: 'stale-list' }],
    })
  })
})

describe('anchors end with the lists they came from', () => {
  const NOW = Date.parse('2026-09-10T12:00:00Z')
  const HOUR = 60 * 60 * 1000
  const POINTER_URL = 'https://other.example/lote'
  const pointerSource: TrustSourceConfig = { ...issuerSource, followPointers: true }

  test("a source's anchors end at the earliest NextUpdate of its lists, plus the grace", async () => {
    const primary = buildJws({
      nextUpdate: iso(NOW + 48 * HOUR),
      pointers: [{ location: POINTER_URL, signers: ['OTHER_ROOT'] }],
    })
    const pointed = buildJws({ services: [{ certificate: 'MIID_POINTED' }], nextUpdate: iso(NOW + 24 * HOUR) })

    await refreshTrustSource(nodeCryptoAgent(), pointerSource, {
      fetchImpl: fetchByUrl({ [URL]: jwsResponse(primary), [POINTER_URL]: jwsResponse(pointed) }),
      now: () => NOW,
    })

    const end = NOW + 24 * HOUR + TRUST_LIST_STALE_GRACE_MS
    expect(trustAnchorStore.get(issuerSource.id, end)).toEqual([ANCHOR, 'MIID_POINTED'])
    expect(trustAnchorStore.get(issuerSource.id, end + 1)).toEqual([])
  })

  test('anchors kept after a failed refresh still end at their own time', async () => {
    const cache = createTrustSourceCache(inMemoryTrustCacheStorage())
    await refreshTrustSource(nodeCryptoAgent(), issuerSource, {
      fetchImpl: fetchByUrl({ [URL]: jwsResponse(buildJws({ nextUpdate: iso(NOW + HOUR) })) }),
      now: () => NOW,
      cache,
    })

    const failed = await refreshTrustSource(nodeCryptoAgent(), issuerSource, {
      fetchImpl: fetchByUrl({}),
      now: () => NOW + HOUR,
      cache,
    })

    expect(failed).toMatchObject({ ok: false, reason: 'http-404' })
    const end = NOW + HOUR + TRUST_LIST_STALE_GRACE_MS
    expect(trustAnchorStore.get(issuerSource.id, end)).toEqual([ANCHOR])
    expect(trustAnchorStore.get(issuerSource.id, end + 1)).toEqual([])
  })

  test('a cached list past its NextUpdate is not loaded; its entry stays as the replay baseline', async () => {
    const cache = createTrustSourceCache(inMemoryTrustCacheStorage())
    const jws = buildJws({ nextUpdate: iso(NOW - HOUR), sequenceNumber: 9 })
    await cache.write(issuerSource.id, { jws, fetchedAt: NOW - 2 * HOUR, sequenceNumber: 9 })

    const result = await loadCachedTrustSource(nodeCryptoAgent(), issuerSource, cache, () => NOW)

    expect(result).toEqual({ sourceId: issuerSource.id, ok: false, reason: 'stale-list' })
    expect(trustAnchorStore.has(issuerSource.id)).toBe(false)
    expect(await cache.read(issuerSource.id)).toEqual({ jws, fetchedAt: NOW - 2 * HOUR, sequenceNumber: 9 })
    expect(
      await refreshTrustSource(nodeCryptoAgent(), issuerSource, {
        fetchImpl: fetchByUrl({ [URL]: jwsResponse(buildJws({ nextUpdate: iso(NOW + HOUR), sequenceNumber: 8 })) }),
        now: () => NOW,
        cache,
      })
    ).toMatchObject({ ok: false, reason: 'sequence-regression' })
  })

  test('a followed list in the cache past its own NextUpdate is left out; the rest loads and ends at its own time', async () => {
    const cache = createTrustSourceCache(inMemoryTrustCacheStorage())
    await cache.write(issuerSource.id, {
      jws: buildJws({
        nextUpdate: iso(NOW + 24 * HOUR),
        pointers: [{ location: POINTER_URL, signers: ['OTHER_ROOT'] }],
      }),
      pointers: [
        {
          location: POINTER_URL,
          jws: buildJws({ services: [{ certificate: 'MIID_POINTED' }], nextUpdate: iso(NOW - HOUR) }),
        },
      ],
      fetchedAt: NOW - HOUR,
    })

    const result = await loadCachedTrustSource(nodeCryptoAgent(), pointerSource, cache, () => NOW)

    expect(result).toEqual({ sourceId: issuerSource.id, ok: true, anchorCount: 1, fetchedAt: NOW - HOUR, stale: false })
    const end = NOW + 24 * HOUR + TRUST_LIST_STALE_GRACE_MS
    expect(trustAnchorStore.get(issuerSource.id, end)).toEqual([ANCHOR])
    expect(trustAnchorStore.get(issuerSource.id, end + 1)).toEqual([])
  })

  test('a loaded list is stale only when it was fetched more than a day ago', async () => {
    const cache = createTrustSourceCache(inMemoryTrustCacheStorage())
    await cache.write(issuerSource.id, { jws: buildJws({ nextUpdate: iso(NOW + HOUR) }), fetchedAt: NOW - 25 * HOUR })

    expect(await loadCachedTrustSource(nodeCryptoAgent(), issuerSource, cache, () => NOW)).toMatchObject({
      ok: true,
      stale: true,
    })
  })
})

describe('refreshTrustSource', () => {
  test('each source keeps its own anchors (no clobbering across sources)', async () => {
    trustAnchorStore.set(accessSource.id, ['SERVICE_ROOT'])
    await refresh(issuerSource, buildJws())
    expect(trustAnchorStore.get(issuerSource.id)).toEqual([ANCHOR])
    expect(trustAnchorStore.get(accessSource.id)).toEqual(['SERVICE_ROOT'])
  })

  test('skips a source without pinned signers', async () => {
    const fetchImpl = fetchByUrl({})
    const result = await refreshTrustSource(nodeCryptoAgent(), { ...issuerSource, pinnedSigners: [] }, { fetchImpl })
    expect(result).toEqual({ sourceId: issuerSource.id, ok: false, reason: 'no-pinned-signers' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  test('surfaces an HTTP error and leaves the anchors untouched', async () => {
    trustAnchorStore.set(issuerSource.id, ['PRESERVED'])
    const result = await refreshTrustSource(nodeCryptoAgent(), issuerSource, { fetchImpl: fetchByUrl({}) })
    expect(result).toEqual({ sourceId: issuerSource.id, ok: false, reason: 'http-404' })
    expect(trustAnchorStore.get(issuerSource.id)).toEqual(['PRESERVED'])
  })

  test('rejects a malformed (non-3-part) JWS', async () => {
    expect(await refresh(issuerSource, 'not.a-jws')).toEqual({
      sourceId: issuerSource.id,
      ok: false,
      reason: 'malformed-jws',
    })
  })

  describe('pointer following', () => {
    const POINTED = 'https://ec.example/pointed-list'
    const withPointer = buildJws({ pointers: [{ location: POINTED, signers: ['POINTED_SIGNER'] }] })
    const pointedList = buildJws(
      {
        services: [{ certificate: 'MIID_POINTED' }],
        // a second-level pointer that must NOT be followed
        pointers: [{ location: 'https://ec.example/deeper', signers: ['DEEPER'] }],
      },
      { x5c: ['POINTED_LEAF', 'POINTED_SIGNER'] }
    )

    test('is off by default: pointers are neither fetched nor reported', async () => {
      const fetchImpl = fetchByUrl({ [URL]: jwsResponse(withPointer), [POINTED]: jwsResponse(pointedList) })
      const result = await refreshTrustSource(nodeCryptoAgent(), issuerSource, { fetchImpl })
      expect(result).toEqual({ sourceId: issuerSource.id, ok: true, anchorCount: 1 })
      expect(fetchImpl).toHaveBeenCalledTimes(1)
    })

    test("follows one level, pinned to the pointer's own signer certificates, and unions the anchors", async () => {
      const validate = jest.fn().mockResolvedValue([])
      const fetchImpl = fetchByUrl({ [URL]: jwsResponse(withPointer), [POINTED]: jwsResponse(pointedList) })
      const result = await refreshTrustSource(
        nodeCryptoAgent({ validate }),
        { ...issuerSource, followPointers: true },
        { fetchImpl }
      )

      expect(result).toEqual({
        sourceId: issuerSource.id,
        ok: true,
        anchorCount: 2,
        pointers: [{ location: POINTED, ok: true, anchorCount: 1 }],
      })
      expect(trustAnchorStore.get(issuerSource.id)).toEqual([ANCHOR, 'MIID_POINTED'])
      expect(validate).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          certificateChain: ['POINTED_LEAF', 'POINTED_SIGNER'],
          trustedCertificates: ['POINTED_SIGNER'],
        })
      )
      // depth 1: the pointed list's own pointer is never fetched
      expect(fetchImpl).toHaveBeenCalledTimes(2)
    })

    test('a pointer without signer certificates is skipped and a failing pointer never fails the source', async () => {
      const unpinned = buildJws({
        pointers: [{ location: POINTED }, { location: 'https://ec.example/broken', signers: ['X'] }],
      })
      const fetchImpl = fetchByUrl({ [URL]: jwsResponse(unpinned) })
      const result = await refreshTrustSource(
        nodeCryptoAgent(),
        { ...issuerSource, followPointers: true },
        { fetchImpl }
      )
      expect(result).toEqual({
        sourceId: issuerSource.id,
        ok: true,
        anchorCount: 1,
        pointers: [
          { location: POINTED, ok: false, reason: 'no-pinned-signers' },
          { location: 'https://ec.example/broken', ok: false, reason: 'http-404' },
        ],
      })
      expect(trustAnchorStore.get(issuerSource.id)).toEqual([ANCHOR])
    })
  })
})

describe('refreshTrustSources', () => {
  test('refreshes every source and isolates failures per source', async () => {
    const fetchImpl = fetchByUrl({
      [issuerSource.url]: jwsResponse(buildJws()),
      [accessSource.url]: () => {
        throw new Error('network down')
      },
    })
    const results = await refreshTrustSources(nodeCryptoAgent(), [issuerSource, accessSource], { fetchImpl })
    expect(results).toEqual([
      { sourceId: issuerSource.id, ok: true, anchorCount: 1 },
      { sourceId: accessSource.id, ok: false, reason: 'network down' },
    ])
    expect(trustAnchorStore.get(issuerSource.id)).toEqual([ANCHOR])
    expect(trustAnchorStore.has(accessSource.id)).toBe(false)
  })
})

describe('on-device cache', () => {
  const POINTER_URL = 'https://other.example/lote'
  const NOW = Date.parse('2026-09-10T12:00:00Z')
  const pointerSource: TrustSourceConfig = { ...issuerSource, followPointers: true }

  test('a refresh stores the verified list and only the pointer lists that verified', async () => {
    const cache = createTrustSourceCache(inMemoryTrustCacheStorage())
    const primary = buildJws({
      sequenceNumber: 3,
      pointers: [
        { location: POINTER_URL, signers: ['OTHER_ROOT'] },
        { location: 'https://broken.example/lote', signers: ['X'] },
      ],
    })
    const pointed = buildJws({ services: [{ certificate: 'MIID_POINTED' }] })
    const fetchImpl = fetchByUrl({ [URL]: jwsResponse(primary), [POINTER_URL]: jwsResponse(pointed) })

    const result = await refreshTrustSource(nodeCryptoAgent(), pointerSource, { fetchImpl, cache, now: () => NOW })

    expect(result).toMatchObject({ ok: true, anchorCount: 2, cached: true })
    expect(await cache.read(issuerSource.id)).toEqual({
      jws: primary,
      pointers: [{ location: POINTER_URL, jws: pointed }],
      fetchedAt: NOW,
      sequenceNumber: 3,
    })
  })

  test('a failed refresh leaves the cache entry untouched', async () => {
    const cache = createTrustSourceCache(inMemoryTrustCacheStorage())
    await cache.write(issuerSource.id, { jws: buildJws(), fetchedAt: NOW })

    await refreshTrustSource(nodeCryptoAgent(), issuerSource, { fetchImpl: fetchByUrl({}), cache })

    expect((await cache.read(issuerSource.id))?.fetchedAt).toBe(NOW)
  })

  test('loads a cached list through the same verification and fills the anchors without any network', async () => {
    const cache = createTrustSourceCache(inMemoryTrustCacheStorage())
    await cache.write(issuerSource.id, { jws: buildJws(), fetchedAt: NOW - 1000 })
    const agent = nodeCryptoAgent()

    const result = await loadCachedTrustSource(agent, issuerSource, cache, () => NOW)

    expect(result).toEqual({ sourceId: issuerSource.id, ok: true, anchorCount: 1, fetchedAt: NOW - 1000, stale: false })
    expect(trustAnchorStore.get(issuerSource.id)).toEqual([ANCHOR])
    expect(agent.x509.validateCertificateChain).toHaveBeenCalledWith({
      certificateChain: ['LEAF'],
      trustedCertificates: ['ROOT'],
    })
  })

  test('reports no-cache when nothing is stored and skips a source without pins', async () => {
    const cache = createTrustSourceCache(inMemoryTrustCacheStorage())

    expect(await loadCachedTrustSource(nodeCryptoAgent(), issuerSource, cache)).toEqual({
      sourceId: issuerSource.id,
      ok: false,
      reason: 'no-cache',
    })
    expect(await loadCachedTrustSource(nodeCryptoAgent(), { ...issuerSource, pinnedSigners: [] }, cache)).toEqual({
      sourceId: issuerSource.id,
      ok: false,
      reason: 'no-pinned-signers',
    })
  })

  test('a cached document that no longer verifies (unsupported algorithm / changed pins) is rejected and evicted', async () => {
    const cache = createTrustSourceCache(inMemoryTrustCacheStorage())
    await cache.write(issuerSource.id, { jws: buildJws({}, { alg: 'RS256' }), fetchedAt: NOW })

    expect(await loadCachedTrustSource(nodeCryptoAgent(), issuerSource, cache)).toEqual({
      sourceId: issuerSource.id,
      ok: false,
      reason: 'unsupported-algorithm',
    })
    expect(await cache.read(issuerSource.id)).toBeUndefined()

    await cache.write(issuerSource.id, { jws: buildJws(), fetchedAt: NOW })
    const validate = jest.fn().mockRejectedValue(new Error('No trusted certificate found'))

    expect(await loadCachedTrustSource(nodeCryptoAgent({ validate }), issuerSource, cache)).toMatchObject({
      ok: false,
    })
    expect(await cache.read(issuerSource.id)).toBeUndefined()
    expect(trustAnchorStore.get(issuerSource.id)).toEqual([])
  })

  test('cached pointer lists are verified against the pins the verified parent list declares', async () => {
    const cache = createTrustSourceCache(inMemoryTrustCacheStorage())
    const primary = buildJws({ pointers: [{ location: POINTER_URL, signers: ['OTHER_ROOT'] }] })
    const pointed = buildJws({ services: [{ certificate: 'MIID_POINTED' }] })
    await cache.write(issuerSource.id, {
      jws: primary,
      pointers: [
        { location: POINTER_URL, jws: pointed },
        { location: 'https://stale.example/lote', jws: buildJws({ services: [{ certificate: 'MIID_STALE' }] }) },
      ],
      fetchedAt: NOW,
    })
    const validate = jest.fn().mockResolvedValue([])

    const result = await loadCachedTrustSource(nodeCryptoAgent({ validate }), pointerSource, cache, () => NOW)

    expect(result).toMatchObject({ ok: true, anchorCount: 2 })
    expect(trustAnchorStore.get(issuerSource.id)).toEqual([ANCHOR, 'MIID_POINTED'])
    expect(validate).toHaveBeenLastCalledWith({
      certificateChain: ['LEAF'],
      trustedCertificates: ['OTHER_ROOT'],
    })
    expect(validate).toHaveBeenCalledTimes(2)
  })
})

/** The scheme information of a valid list, for payloads that break one field of it. */
function listInformation() {
  return buildList().LoTE.ListAndSchemeInformation
}
