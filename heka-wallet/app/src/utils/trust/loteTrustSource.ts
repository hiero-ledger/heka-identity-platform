import { X509Certificate } from '@credo-ts/core'
import { CompatLoteDocument, validateLote } from '@owf/eudi-lote'

import { trustAnchorStore } from './trustAnchorStore'
import { TrustSourceCache } from './trustSourceCache'
import { TrustRole, TrustSourceConfig } from './trustSources'

/**
 * Loader for one configured trust source: an ETSI TS 119 602 List of Trusted Entities (LoTE), published as a
 * compact JAdES signature (a compact JWS with the signer chain in `x5c`).
 */

/**
 * The algorithms a list may be signed with: ECDSA on P-256 and P-384, which Credo's key management verifies on the
 * device. A list signed with an RSA key (the European Commission's are) is refused.
 */
const LIST_SIGNATURE_ALGORITHMS = ['ES256', 'ES384'] as const

type ListSignatureAlgorithm = (typeof LIST_SIGNATURE_ALGORITHMS)[number]

/** The agent APIs a refresh needs, structural so the trust modules don't depend on `HekaWalletAgent`. */
export interface TrustVerifyAgent {
  x509: {
    validateCertificateChain(options: { certificateChain: string[]; trustedCertificates?: string[] }): Promise<unknown>
  }
  kms: {
    verify(options: {
      key: { publicJwk: unknown }
      algorithm: ListSignatureAlgorithm
      data: Uint8Array
      signature: Uint8Array
    }): Promise<{ verified: boolean }>
  }
}

export interface TrustRefreshOptions {
  /** Override for tests; defaults to the global `fetch`. */
  fetchImpl?: typeof fetch
  /** When set, every successfully verified list (and followed pointer list) is written to this cache. */
  cache?: TrustSourceCache
  /** Clock override for tests; defaults to `Date.now`. */
  now?: () => number
}

export interface PointerRefreshResult {
  location: string
  ok: boolean
  reason?: string
  anchorCount?: number
}

export interface TrustSourceRefreshResult {
  sourceId: string
  ok: boolean
  reason?: string
  /** Anchors now trusted from this source (own list + followed pointers). */
  anchorCount?: number
  /** Per-pointer outcomes when `followPointers` is on. A failed pointer never fails the source. */
  pointers?: PointerRefreshResult[]
  /** Whether the verified documents were written to the cache (only reported when a cache is configured). */
  cached?: boolean
}

export interface TrustSourceCacheLoadResult {
  sourceId: string
  ok: boolean
  reason?: string
  anchorCount?: number
  /** Epoch ms the cached list was fetched. */
  fetchedAt?: number
  /** Fetched more than `TRUST_CACHE_STALE_AFTER_MS` ago: refresh soon. */
  stale?: boolean
}

/** A list loaded from the cache that was fetched longer ago than this is refreshed in the background. */
export const TRUST_CACHE_STALE_AFTER_MS = 24 * 60 * 60 * 1000

/**
 * Grace after a list's `NextUpdate` (publisher clock skew, lag). Past `NextUpdate` plus the grace a list counts as
 * absent: it is not accepted from the network or the cache, and the anchors it gave end.
 */
export const TRUST_LIST_STALE_GRACE_MS = 5 * 60 * 1000

/**
 * Last accepted `LoTESequenceNumber` per list location in this runtime (seeded from the cache on load).
 * A refresh that fetches a *lower* sequence than this is a replay of an older issue and is rejected: a
 * validly signed old list must not bring a since-delisted issuer back.
 */
const lastAcceptedSequence = new Map<string, number>()

/** Forget the accepted sequence numbers (tests). */
export function resetAcceptedSequences(): void {
  lastAcceptedSequence.clear()
}

const LOTE_SERVICE_TYPE_PREFIX = 'http://uri.etsi.org/19602/SvcType/'

/**
 * The service types whose certificates become anchors, per role. A source only ever yields the anchors of its own
 * role, so a list carrying both issuer and access-certificate services never cross-contaminates, and a service of
 * any other type, or without a type, yields none.
 */
const SERVICE_TYPES_BY_ROLE: Record<TrustRole, ReadonlySet<string>> = {
  'credential-issuer': new Set([
    `${LOTE_SERVICE_TYPE_PREFIX}PID/Issuance`,
    `${LOTE_SERVICE_TYPE_PREFIX}PubEAA/Issuance`,
    // ETSI TS 119 612's type for providers of non-qualified attestations: the issuer entries of Heka's own lists
    'http://uri.etsi.org/TrstSvc/Svctype/EAA',
  ]),
  'access-certificate-authority': new Set([`${LOTE_SERVICE_TYPE_PREFIX}WRPAC/Issuance`]),
}

type Lote = CompatLoteDocument['LoTE']

interface LotePointer {
  location: string
  pinnedSigners: string[]
}

interface VerifiedLote {
  anchors: string[]
  pointers: LotePointer[]
  /** `ListAndSchemeInformation.NextUpdate` as epoch ms. */
  nextUpdate: number
  /** `ListAndSchemeInformation.LoTESequenceNumber`, when it is not negative. */
  sequenceNumber?: number
}

type LoadOutcome = { ok: true; lote: VerifiedLote; jws: string } | { ok: false; reason: string }

// `Buffer` in React Native is the global from the app's shim.js
function base64UrlToBytes(input: string): Uint8Array {
  return Uint8Array.from(Buffer.from(input.replace(/-/g, '+').replace(/_/g, '/'), 'base64'))
}
function base64UrlToString(input: string): string {
  return Buffer.from(input.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')
}

const isListSignatureAlgorithm = (alg: unknown): alg is ListSignatureAlgorithm =>
  LIST_SIGNATURE_ALGORITHMS.some((algorithm) => algorithm === alg)

/** ETSI TS 119 612's extended key usage for trusted list signing, `id-tsl-kp-tslSigning`. */
const TSL_SIGNING_EXTENDED_KEY_USAGE = '0.4.0.2231.3.0'

/**
 * A pinned CA also issues leaves that are not list signers (Heka's service root issues every tenant's SD-JWT VC
 * issuer and request signer), and a credential's issuer-signed JWS can carry a list: so the leaf must be pinned
 * itself or carry the list signing usage.
 */
const isListSigner = (leaf: X509Certificate, pinnedSigners: string[]): boolean =>
  // Credo's enum of extended key usages lacks this OID; the getter returns every OID as it is in the certificate
  (leaf.extendedKeyUsage as readonly string[]).includes(TSL_SIGNING_EXTENDED_KEY_USAGE) ||
  pinnedSigners.some((pinned) => leaf.equal(X509Certificate.fromEncodedCertificate(pinned)))

/** Matched by suffix: the status URIs differ between TS 119 612 and the TS 119 602 list types. */
const isActive = (status: string | undefined): boolean =>
  status === undefined || status.endsWith('/granted') || status.endsWith('/notified')

const isServiceOfRole = (serviceType: string | undefined, role: TrustRole): boolean =>
  serviceType !== undefined && SERVICE_TYPES_BY_ROLE[role].has(serviceType)

function certificateValues(certificates: ReadonlyArray<{ val: string }> | undefined): string[] {
  return (certificates ?? []).map((certificate) => certificate.val.replace(/\s+/g, '')).filter((value) => value !== '')
}

function extractAnchors(lote: Lote, role: TrustRole): string[] {
  const anchors = (lote.TrustedEntitiesList ?? []).flatMap((entity) =>
    entity.TrustedEntityServices.flatMap(({ ServiceInformation: info }) =>
      isActive(info.ServiceStatus) && isServiceOfRole(info.ServiceTypeIdentifier, role)
        ? certificateValues(info.ServiceDigitalIdentity.X509Certificates)
        : []
    )
  )
  return [...new Set(anchors)]
}

function extractPointers(lote: Lote): LotePointer[] {
  return (lote.ListAndSchemeInformation.PointersToOtherLoTE ?? [])
    .filter((pointer) => /^https?:\/\//i.test(pointer.LoTELocation))
    .map((pointer) => ({
      location: pointer.LoTELocation,
      pinnedSigners: [
        ...new Set(
          pointer.ServiceDigitalIdentities.flatMap((identity) => certificateValues(identity.X509Certificates))
        ),
      ],
    }))
}

/** `compat` mode accepts the deviations of the lists in use that don't change who is trusted. */
function readLote(payloadJson: string, role: TrustRole): VerifiedLote | undefined {
  let payload: unknown
  try {
    payload = JSON.parse(payloadJson)
  } catch {
    return undefined
  }
  const result = validateLote(payload, { mode: 'compat' })
  if (!result.valid) return undefined

  const lote = result.lote.LoTE
  const information = lote.ListAndSchemeInformation
  // RFC 3339 also allows a lowercase `t` and `z`, which `Date.parse` need not accept
  const nextUpdate = Date.parse(information.NextUpdate.toUpperCase())
  if (Number.isNaN(nextUpdate)) return undefined
  return {
    anchors: extractAnchors(lote, role),
    pointers: extractPointers(lote),
    nextUpdate,
    ...(information.LoTESequenceNumber >= 0 ? { sequenceNumber: information.LoTESequenceNumber } : {}),
  }
}

const isPastNextUpdate = (lote: VerifiedLote, now: number): boolean => lote.nextUpdate + TRUST_LIST_STALE_GRACE_MS < now

const anchorsEndOf = (lists: VerifiedLote[]): number =>
  Math.min(...lists.map((lote) => lote.nextUpdate)) + TRUST_LIST_STALE_GRACE_MS

function checkFreshnessAndRecordSequence(
  location: string,
  lote: VerifiedLote,
  now: number,
  baseline: number | undefined
): { ok: true } | { ok: false; reason: 'stale-list' | 'sequence-regression' } {
  if (isPastNextUpdate(lote, now)) return { ok: false, reason: 'stale-list' }
  if (lote.sequenceNumber !== undefined) {
    const last = Math.max(baseline ?? -1, lastAcceptedSequence.get(location) ?? -1)
    if (last >= 0 && lote.sequenceNumber < last) return { ok: false, reason: 'sequence-regression' }
    lastAcceptedSequence.set(location, lote.sequenceNumber)
  }
  return { ok: true }
}

/** The single trust decision for a list, shared by the network path and the on-device cache. */
export async function verifySignedLote(
  agent: TrustVerifyAgent,
  jws: string,
  pinnedSigners: string[],
  role: TrustRole
): Promise<LoadOutcome> {
  try {
    const compact = jws.trim()
    const parts = compact.split('.')
    if (parts.length !== 3) return { ok: false, reason: 'malformed-jws' }
    const [headerB64, payloadB64, signatureB64] = parts

    // No `typ` is required: the lists in use differ in it, and Heka's own have none.
    const header = JSON.parse(base64UrlToString(headerB64)) as { alg?: unknown; x5c?: unknown }
    if (!isListSignatureAlgorithm(header.alg)) return { ok: false, reason: 'unsupported-algorithm' }
    // The signer is found by its chain only, never by a certificate thumbprint in the header.
    const x5c = header.x5c
    if (!Array.isArray(x5c) || x5c.length === 0 || !x5c.every((c) => typeof c === 'string')) {
      return { ok: false, reason: 'no-x5c' }
    }
    const certificateChain = x5c as string[]

    await agent.x509.validateCertificateChain({ certificateChain, trustedCertificates: pinnedSigners })
    const signerLeaf = X509Certificate.fromEncodedCertificate(certificateChain[0])
    if (!isListSigner(signerLeaf, pinnedSigners)) return { ok: false, reason: 'not-a-list-signer' }

    const { verified } = await agent.kms.verify({
      key: { publicJwk: signerLeaf.publicJwk.toJson() },
      algorithm: header.alg,
      data: Uint8Array.from(Buffer.from(`${headerB64}.${payloadB64}`, 'utf8')),
      signature: base64UrlToBytes(signatureB64),
    })
    if (!verified) return { ok: false, reason: 'invalid-signature' }

    // The payload is read only after its signature verified
    const lote = readLote(base64UrlToString(payloadB64), role)
    if (!lote) return { ok: false, reason: 'invalid-lote' }
    return { ok: true, jws: compact, lote }
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : 'unknown-error' }
  }
}

async function fetchSignedLote(
  agent: TrustVerifyAgent,
  url: string,
  pinnedSigners: string[],
  role: TrustRole,
  doFetch: typeof fetch
): Promise<LoadOutcome> {
  let jws: string
  try {
    const response = await doFetch(url)
    if (!response.ok) return { ok: false, reason: `http-${response.status}` }
    jws = await response.text()
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : 'unknown-error' }
  }
  return verifySignedLote(agent, jws, pinnedSigners, role)
}

/**
 * Pointers are followed one level, each pinned to the signer certificates the verified list gives for it. Never
 * throws: on failure the previous slice and cache entry stay, and the slice still ends at its own time.
 */
export async function refreshTrustSource(
  agent: TrustVerifyAgent,
  source: TrustSourceConfig,
  options: TrustRefreshOptions = {}
): Promise<TrustSourceRefreshResult> {
  const { id: sourceId, role } = source
  const doFetch = options.fetchImpl ?? fetch

  if (!source.url) return { sourceId, ok: false, reason: 'no-url' }
  if (source.pinnedSigners.length === 0) return { sourceId, ok: false, reason: 'no-pinned-signers' }

  const primary = await fetchSignedLote(agent, source.url, source.pinnedSigners, role, doFetch)
  if (!primary.ok) return { sourceId, ok: false, reason: primary.reason }

  // A validly signed list can still be an old one replayed: reject it (slice and cache stay as they are).
  const now = (options.now ?? Date.now)()
  const cachedSequence = options.cache
    ? (await options.cache.read(sourceId).catch(() => undefined))?.sequenceNumber
    : undefined
  const freshness = checkFreshnessAndRecordSequence(source.url, primary.lote, now, cachedSequence)
  if (!freshness.ok) return { sourceId, ok: false, reason: freshness.reason }

  const anchors = [...primary.lote.anchors]
  const acceptedLists = [primary.lote]
  const verifiedPointers: Array<{ location: string; jws: string }> = []
  let pointers: PointerRefreshResult[] | undefined
  if (source.followPointers) {
    pointers = []
    for (const pointer of primary.lote.pointers) {
      if (pointer.pinnedSigners.length === 0) {
        pointers.push({ location: pointer.location, ok: false, reason: 'no-pinned-signers' })
        continue
      }
      const followed = await fetchSignedLote(agent, pointer.location, pointer.pinnedSigners, role, doFetch)
      const accepted = followed.ok
        ? checkFreshnessAndRecordSequence(pointer.location, followed.lote, now, undefined)
        : followed
      if (followed.ok && accepted.ok) {
        anchors.push(...followed.lote.anchors)
        acceptedLists.push(followed.lote)
        verifiedPointers.push({ location: pointer.location, jws: followed.jws })
        pointers.push({ location: pointer.location, ok: true, anchorCount: followed.lote.anchors.length })
      } else {
        pointers.push({
          location: pointer.location,
          ok: false,
          reason: accepted.ok ? 'unknown-error' : accepted.reason,
        })
      }
    }
  }

  const unique = [...new Set(anchors)]
  trustAnchorStore.set(sourceId, unique, anchorsEndOf(acceptedLists))

  let cached: boolean | undefined
  if (options.cache) {
    cached = await options.cache
      .write(sourceId, {
        jws: primary.jws,
        pointers: verifiedPointers,
        fetchedAt: now,
        ...(primary.lote.sequenceNumber !== undefined ? { sequenceNumber: primary.lote.sequenceNumber } : {}),
      })
      .then(
        () => true,
        () => false
      )
  }
  return {
    sourceId,
    ok: true,
    anchorCount: unique.length,
    ...(pointers ? { pointers } : {}),
    ...(cached !== undefined ? { cached } : {}),
  }
}

/** Refresh every configured source concurrently; each source degrades independently. */
export function refreshTrustSources(
  agent: TrustVerifyAgent,
  sources: TrustSourceConfig[],
  options: TrustRefreshOptions = {}
): Promise<TrustSourceRefreshResult[]> {
  return Promise.all(sources.map((source) => refreshTrustSource(agent, source, options)))
}

/**
 * Load one source from the on-device cache, without network. A cached list is verified against the configured
 * pins, and a followed one against the pins its verified parent gives, never against anything cached.
 */
export async function loadCachedTrustSource(
  agent: TrustVerifyAgent,
  source: TrustSourceConfig,
  cache: TrustSourceCache,
  now: () => number = Date.now
): Promise<TrustSourceCacheLoadResult> {
  const { id: sourceId, role } = source
  if (source.pinnedSigners.length === 0) return { sourceId, ok: false, reason: 'no-pinned-signers' }

  const entry = await cache.read(sourceId).catch(() => undefined)
  if (!entry) return { sourceId, ok: false, reason: 'no-cache' }

  const primary = await verifySignedLote(agent, entry.jws, source.pinnedSigners, role)
  if (!primary.ok) {
    await cache.evict(sourceId).catch(() => undefined)
    return { sourceId, ok: false, reason: primary.reason }
  }

  const current = now()
  // The entry stays: its sequence number is the replay baseline of the next refresh.
  if (isPastNextUpdate(primary.lote, current)) return { sourceId, ok: false, reason: 'stale-list' }

  const anchors = [...primary.lote.anchors]
  const loadedLists = [primary.lote]
  if (source.followPointers) {
    for (const cachedPointer of entry.pointers ?? []) {
      const pointer = primary.lote.pointers.find((candidate) => candidate.location === cachedPointer.location)
      if (!pointer || pointer.pinnedSigners.length === 0) continue
      const followed = await verifySignedLote(agent, cachedPointer.jws, pointer.pinnedSigners, role)
      if (followed.ok && !isPastNextUpdate(followed.lote, current)) {
        anchors.push(...followed.lote.anchors)
        loadedLists.push(followed.lote)
      }
    }
  }

  const unique = [...new Set(anchors)]
  trustAnchorStore.set(sourceId, unique, anchorsEndOf(loadedLists))
  const knownSequence = Math.max(entry.sequenceNumber ?? -1, primary.lote.sequenceNumber ?? -1)
  if (knownSequence >= 0) {
    lastAcceptedSequence.set(source.url, Math.max(knownSequence, lastAcceptedSequence.get(source.url) ?? -1))
  }

  const stale = current - entry.fetchedAt > TRUST_CACHE_STALE_AFTER_MS
  return { sourceId, ok: true, anchorCount: unique.length, fetchedAt: entry.fetchedAt, stale }
}

/** Load every configured source from the cache concurrently; each source degrades independently. */
export function loadCachedTrustSources(
  agent: TrustVerifyAgent,
  sources: TrustSourceConfig[],
  cache: TrustSourceCache,
  now: () => number = Date.now
): Promise<TrustSourceCacheLoadResult[]> {
  return Promise.all(sources.map((source) => loadCachedTrustSource(agent, source, cache, now)))
}
