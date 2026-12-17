import type { TrustedList, TrustedListPointer } from '@owf/eudi-tl'

import { X509Certificate as NodeX509Certificate } from 'node:crypto'

import { TypedArrayEncoder, X509Certificate } from '@credo-ts/core'
import { Inject, Injectable } from '@nestjs/common'
import {
  getEuLotlTrustAnchors,
  getPointerSigningCertificates,
  getTrustAnchors,
  parseTrustedList,
  ServiceStatus,
  TrustedListProfiles,
  TslType,
  validateTrustedListProfile,
  verifyTrustedListSignature,
} from '@owf/eudi-tl'

import { Agent, AGENT_TOKEN } from 'common/agent'
import { InjectLogger, Logger } from 'common/logger'

import { readLote, verifyLoteSignature } from './eu-lote'
import { EU_TL_SERVICE_TYPE } from './eu-service-types'

/** What an EU list says a trusted entity issues: person identification data, or one of three kinds of attestation. */
export type EuTrustedEntityCategory = 'pid' | 'pubEaa' | 'qeaa' | 'eaa'

/** One trusted entity of an accepted EU list, reduced to what a verification needs. Certificates are base64 DER. */
export interface EuTrustedEntity {
  category: EuTrustedEntityCategory
  /** The certificates of the entity's issuance services: at least one. */
  issuance: string[]
  /** The certificates of its revocation services. Absent when the list names none. */
  status?: string[]
}

/** An EU list that passed every check of the ingestion. */
export interface EuTrustedEntityList {
  location: string
  /** Absent when the list declares none, as a closed XML list does. */
  nextUpdate?: Date
  entities: EuTrustedEntity[]
}

/** An EU list that was not accepted in this run, so its last accepted copy is all a verifier may still use. */
export interface EuListFailure {
  location: string
  /** The Member State of a national XML list. */
  territory?: string
  reason: string
}

/** The outcome of one ingestion run, list by list. */
export interface EuListIngestion {
  lists: EuTrustedEntityList[]
  failed: EuListFailure[]
}

/** Network limits for the trust documents, which are fetched in the background and never inside a verification. */
export interface TrustDocumentLimits {
  /** Per-request timeout, headers and body included. */
  timeoutMs: number
  /** Maximum size of a TS 119 612 XML document (the list of lists or a national list). */
  trustedListBytes: number
  /** Maximum size of a TS 119 602 LoTE. */
  loteBytes: number
}

/** Grace after a list's `NextUpdate` before it counts as stale (publisher clock skew, publication lag). */
export const LIST_NEXT_UPDATE_GRACE_MS = 5 * 60 * 1000

export const DEFAULT_TRUST_DOCUMENT_LIMITS: Readonly<TrustDocumentLimits> = {
  timeoutMs: 15_000,
  trustedListBytes: 20 * 1024 * 1024,
  loteBytes: 5 * 1024 * 1024,
}

const XML_LIST_MIME_TYPE = 'application/vnd.etsi.tsl+xml'

/**
 * **Ingestion** of the EU trust lists: the one place that fetches, verifies and reads them, for the service's own
 * verifier trust (`VerifierTrustAnchorService`).
 *
 * - `lotl`: the eIDAS **List of Trusted Lists** and the national XML lists it points to (ETSI TS 119 612), read with
 *   `@owf/eudi-tl`. The providers of qualified attestations are listed there.
 * - `lote`: the configured **Lists of Trusted Entities** (ETSI TS 119 602), read with `@owf/eudi-jades` and
 *   `@owf/eudi-lote` (`eu-lote.ts`). The PID providers and the public sector attestation providers are listed there.
 *
 * Each list is accepted only as a whole and only when its signature comes from a pinned signer whose certificate is
 * valid now, it is not past its `NextUpdate` and it is not older than the copy accepted before. A list that fails is
 * reported with its reason and adds no anchor; the other lists go on. Which services become anchors is a fixed table,
 * whatever a list or the configuration says, and every fetch is bounded by {@link TrustDocumentLimits}.
 */
@Injectable()
export class EuTrustAnchorIngestionService {
  /** Mutable so tests can tighten the limits; production uses the defaults. */
  public limits: TrustDocumentLimits = { ...DEFAULT_TRUST_DOCUMENT_LIMITS }

  /** Last accepted `TSLSequenceNumber` or `LoTESequenceNumber` per list location (this process only). */
  private readonly lastSequenceByLocation = new Map<string, number>()

  public constructor(
    @Inject(AGENT_TOKEN) private readonly agent: Agent,
    @InjectLogger(EuTrustAnchorIngestionService) private readonly logger: Logger,
  ) {}

  /**
   * Traverse the EU **List of Trusted Lists**: verify it against the pinned signers of the European Commission, then
   * read each national list it points to, verified against the signers the list of lists publishes for it.
   *
   * National lists are loaded one at a time: parsing and verifying one takes a few hundred megabytes for a moment.
   *
   * @throws when the list of lists itself can't be fetched or trusted, in which case no national list is read
   */
  public async ingestLotl(): Promise<EuListIngestion> {
    const { euLotlUrl, euLotlSignerCertificates, euLotlSchemeTerritories } = this.agent.agencyConfig
    const label = 'the EU List of Trusted Lists'

    let listOfLists: TrustedList
    try {
      const xml = await this.fetchTrustDocument(euLotlUrl, label, this.limits.trustedListBytes)
      const signers =
        euLotlSignerCertificates.length > 0
          ? euLotlSignerCertificates.map((certificate) => TypedArrayEncoder.fromBase64(certificate))
          : getEuLotlTrustAnchors()
      listOfLists = await this.loadSignedTrustedList(xml, signers)
      // As `loadEuLotl` of the package does: another list signed by the same certificates is not the list of lists,
      // and its pointers say nothing about who signs the national lists
      const profile = validateTrustedListProfile(listOfLists, TrustedListProfiles.euLotl)
      if (!profile.valid) {
        const [issue] = profile.issues.filter(({ severity }) => severity === 'error')
        throw new Error(`It is not a conforming EU List of Trusted Lists${issue ? `: ${issue.message}` : ''}`)
      }
      this.checkFreshnessAndRecordSequence(euLotlUrl, listOfLists.nextUpdate, listOfLists.sequenceNumber)
    } catch (error) {
      throw new Error(`${label} (${euLotlUrl}) was not accepted: ${describeError(error)}`, { cause: error })
    }

    const territories = euLotlSchemeTerritories.map((territory) => territory.toUpperCase())
    const pointers = new Map<string, TrustedListPointer>()
    for (const pointer of listOfLists.pointersToOtherLists ?? []) {
      const isXmlList = pointer.mimeType?.toLowerCase().split(';')[0].trim() === XML_LIST_MIME_TYPE
      const isListOfLists =
        pointer.location === euLotlUrl || withoutScheme(pointer.tslType) === withoutScheme(TslType.EUlistofthelists)
      const inTerritory = territories.length === 0 || territories.includes(pointer.schemeTerritory?.toUpperCase() ?? '')
      if (isXmlList && !isListOfLists && inTerritory) pointers.set(pointer.location, pointer)
    }

    const lists: EuTrustedEntityList[] = []
    const failed: EuListFailure[] = []
    for (const pointer of pointers.values()) {
      const territory = pointer.schemeTerritory
      try {
        lists.push(await this.ingestNationalList(listOfLists, pointer))
      } catch (error) {
        failed.push({ location: pointer.location, ...(territory ? { territory } : {}), reason: describeError(error) })
      }
    }

    if (failed.length > 0) {
      // Name every Member State that is missing, so that partial coverage is never silent
      this.logger.warn(
        { failed, accepted: lists.length, total: pointers.size },
        `EU List of Trusted Lists: ${failed.length} of ${pointers.size} national list(s) were not accepted`,
      )
    }
    return { lists, failed }
  }

  /**
   * Read the configured **Lists of Trusted Entities**, each against the signer certificates pinned for that list
   * alone and at the validation level of its source.
   */
  public async ingestLote(): Promise<EuListIngestion> {
    const sources = this.agent.agencyConfig.euLoteSources
    const lists: EuTrustedEntityList[] = []
    const failed: EuListFailure[] = []

    for (const source of sources) {
      const label = `LoTE ${source.url}`
      try {
        const jws = await this.fetchTrustDocument(source.url, label, this.limits.loteBytes)
        const { payload, signerCertificate } = await verifyLoteSignature(jws.trim(), source.signerCertificates)
        // Neither package looks at the certificate itself
        assertValidNow(signerCertificate)
        const lote = readLote(payload, source)
        const nextUpdate = this.checkFreshnessAndRecordSequence(source.url, lote.nextUpdate, lote.sequenceNumber)
        lists.push({ location: source.url, nextUpdate, entities: this.usableEntities(lote.entities, label) })
      } catch (error) {
        failed.push({ location: source.url, reason: describeError(error) })
      }
    }

    if (failed.length > 0) {
      this.logger.warn(
        { failed, accepted: lists.length, total: sources.length },
        `EU Lists of Trusted Entities: ${failed.length} of ${sources.length} list(s) were not accepted`,
      )
    }
    return { lists, failed }
  }

  private async ingestNationalList(
    listOfLists: TrustedList,
    pointer: TrustedListPointer,
  ): Promise<EuTrustedEntityList> {
    const label = `national Trusted List ${pointer.schemeTerritory ?? pointer.location}`
    const signers = getPointerSigningCertificates(listOfLists, {
      location: pointer.location,
      mimeType: XML_LIST_MIME_TYPE,
    })
    if (signers.length === 0) throw new Error('The list of lists publishes no signer certificate for this list')
    const xml = await this.fetchTrustDocument(pointer.location, label, this.limits.trustedListBytes)
    const list = await this.loadSignedTrustedList(xml, signers)
    const nextUpdate = this.checkFreshnessAndRecordSequence(pointer.location, list.nextUpdate, list.sequenceNumber)

    // One entry per trust service provider. Of everything a national list holds (certificate authorities, time
    // stamping, delivery and validation services), only the issuance of qualified attestations makes an issuer.
    // A qualified service is either granted or withdrawn (TS 119 612, 5.5.4): the other statuses the package counts
    // as active belong to services that are not qualified, or to the time before eIDAS.
    const entities = list.providers.flatMap((provider): EuTrustedEntity[] => {
      const issuance = getTrustAnchors(
        { ...list, providers: [provider] },
        {
          serviceStatus: [ServiceStatus.Granted],
          serviceTypeIdentifier: [EU_TL_SERVICE_TYPE.eaaQ],
          requireCertificate: true,
        },
      ).flatMap((anchor) => (anchor.certificate ? [anchor.certificate] : []))
      return issuance.length > 0 ? [{ category: 'qeaa', issuance }] : []
    })
    return { location: pointer.location, nextUpdate, entities: this.usableEntities(entities, label) }
  }

  /**
   * Verify the signature of an XML list against `signers`, check the certificate that signed, and parse the list.
   * This is `loadTrustedList` of `@owf/eudi-tl` in its two steps, because that function doesn't return the signer,
   * and the package doesn't look at the signer's validity period.
   */
  private async loadSignedTrustedList(xml: string, signers: Uint8Array[]): Promise<TrustedList> {
    const { signerCertificateBase64 } = await verifyTrustedListSignature(xml, { trustAnchors: signers })
    assertValidNow(signerCertificateBase64)
    return parseTrustedList(xml)
  }

  /**
   * The entities with the certificates Credo can parse, each once. Credo parses every trusted certificate on each
   * chain validation, so one unreadable certificate in a list would otherwise fail every verification. An entity left
   * without an issuance certificate is dropped.
   */
  private usableEntities(entities: EuTrustedEntity[], label: string): EuTrustedEntity[] {
    const dropped: string[] = []
    const usable = (certificates: string[]): string[] => {
      const parsed = new Set<string>()
      for (const certificate of certificates) {
        try {
          parsed.add(X509Certificate.fromEncodedCertificate(certificate.replace(/\s+/g, '')).toString('base64'))
        } catch (error) {
          dropped.push(describeError(error))
        }
      }
      return [...parsed]
    }

    const result = entities.flatMap((entity): EuTrustedEntity[] => {
      const issuance = usable(entity.issuance)
      const status = entity.status ? usable(entity.status) : []
      if (issuance.length === 0) return []
      // Revocation certificates that are all unreadable leave an empty list, which Credo passes through: the
      // entity's status lists then have no trusted signer. Leaving `status` out would trust the issuer's own chain
      return [{ category: entity.category, issuance, ...(entity.status ? { status } : {}) }]
    })
    if (dropped.length > 0) {
      this.logger.warn(
        { dropped },
        `${label}: ${dropped.length} certificate(s) could not be parsed and were left out; the rest of the list is used`,
      )
    }
    return result
  }

  /**
   * Freshness and replay guard for one list whose signature was verified: refuse a list past its `NextUpdate` (plus
   * {@link LIST_NEXT_UPDATE_GRACE_MS}) and a sequence number below the last one accepted from the same location, and
   * record the sequence number on acceptance. A list without a `NextUpdate` or without a sequence number is not
   * judged on that criterion. Returns the `NextUpdate`.
   */
  private checkFreshnessAndRecordSequence(
    location: string,
    nextUpdate: string | undefined,
    sequenceNumber: number | undefined,
  ): Date | undefined {
    const nextUpdateTime = nextUpdate === undefined ? undefined : Date.parse(nextUpdate)
    if (nextUpdateTime !== undefined) {
      if (Number.isNaN(nextUpdateTime)) throw new Error(`The list has a NextUpdate that is not a date: '${nextUpdate}'`)
      if (nextUpdateTime + LIST_NEXT_UPDATE_GRACE_MS < Date.now()) {
        throw new Error(`The list is stale: its NextUpdate ${new Date(nextUpdateTime).toISOString()} has passed`)
      }
    }
    if (sequenceNumber !== undefined) {
      const last = this.lastSequenceByLocation.get(location)
      if (last !== undefined && sequenceNumber < last) {
        throw new Error(`The sequence number of the list went back: got ${sequenceNumber}, last accepted ${last}`)
      }
      this.lastSequenceByLocation.set(location, sequenceNumber)
    }
    return nextUpdateTime === undefined ? undefined : new Date(nextUpdateTime)
  }

  /**
   * Fetch a trust list within the limits: the request times out after `limits.timeoutMs`, and a body larger than
   * `maxBytes`, declared or streamed, is abandoned.
   */
  private async fetchTrustDocument(url: string, label: string, maxBytes: number): Promise<string> {
    const where = `${label} (${url})`
    let response: Response
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(this.limits.timeoutMs) })
    } catch (error) {
      const reason =
        error instanceof Error && error.name === 'TimeoutError'
          ? `timed out after ${this.limits.timeoutMs} ms`
          : error instanceof Error
            ? error.message
            : String(error)
      throw new Error(`Failed to fetch ${where}: ${reason}`, { cause: error })
    }
    if (!response.ok) {
      throw new Error(`Failed to fetch ${where}: HTTP ${response.status}`)
    }
    const declaredLength = Number(response.headers?.get?.('content-length') ?? Number.NaN)
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      throw new Error(`${where} is too large: ${declaredLength} bytes declared (limit ${maxBytes})`)
    }
    return readBodyBounded(response, maxBytes, where)
  }
}

/**
 * Refuse a list signer certificate outside its validity period. There is no way to accept an expired signer.
 *
 * The certificate is read with Node's parser. Credo's reads only certificates whose key its own key management has,
 * and list signers have others: the German national list is signed with an RSASSA-PSS key.
 */
function assertValidNow(certificateBase64: string): void {
  const certificate = new NodeX509Certificate(Buffer.from(certificateBase64, 'base64'))
  const notBefore = new Date(certificate.validFrom)
  const notAfter = new Date(certificate.validTo)
  const now = Date.now()
  if (now < notBefore.getTime() || now > notAfter.getTime()) {
    throw new Error(
      `The certificate that signed the list (${certificate.subject.replace(/\n/g, ', ')}) is not valid now: ` +
        `it is valid from ${notBefore.toISOString()} to ${notAfter.toISOString()}`,
    )
  }
}

/** The part of a TSL type URI that identifies it: lists in use write some of them with `https`. */
const withoutScheme = (uri: string | undefined): string | undefined => uri?.replace(/^https?:/, '')

/**
 * The message of anything thrown, with the message of its cause. The OWF packages put the reason of a failed
 * signature there, and a malformed XML list throws xmldom's `ParseError`, which none of the packages' error classes
 * covers.
 */
function describeError(error: unknown): string {
  const messageOf = (value: unknown): string | undefined => {
    if (typeof value === 'string') return value
    // Also what is thrown without being an Error, as xml-core does
    if (typeof value === 'object' && value !== null && 'message' in value && typeof value.message === 'string') {
      return value.message
    }
    return undefined
  }
  const message = messageOf(error) ?? 'unknown error'
  const cause = error instanceof Error ? messageOf(error.cause) : undefined
  return cause && !message.includes(cause) ? `${message} (${cause})` : message
}

/**
 * Read a response body as UTF-8 text, giving up as soon as more than `maxBytes` have arrived (the stream
 * is cancelled, nothing further is buffered). Falls back to `text()` for bodies that expose no stream.
 */
async function readBodyBounded(response: Response, maxBytes: number, where: string): Promise<string> {
  const tooLarge = () => new Error(`${where} is too large: more than ${maxBytes} bytes (limit ${maxBytes})`)
  const body = response.body
  if (!body || typeof body.getReader !== 'function') {
    const text = await response.text()
    if (Buffer.byteLength(text, 'utf8') > maxBytes) throw tooLarge()
    return text
  }
  const reader = body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw tooLarge()
    }
    chunks.push(Buffer.from(value))
  }
  return Buffer.concat(chunks).toString('utf8')
}
