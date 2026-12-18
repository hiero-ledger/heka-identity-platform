import { createHash } from 'node:crypto'

import { createMock } from '@golevelup/ts-vitest'
import * as eudiTl from '@owf/eudi-tl'

import { Agent } from 'common/agent'
import { Logger } from 'common/logger'

import {
  createTestCertificate,
  RSA_PSS_KEY_CERTIFICATE,
  signWithTestKey,
  TestCertificate,
} from '../../__tests__/test-certificates'
import { EuListIngestion, EuTrustAnchorIngestionService } from '../eu-trust-anchor-ingestion.service'

// The package itself, with the two functions the tests watch or redirect wrapped in spies
vi.mock('@owf/eudi-tl', async (importOriginal) => {
  const actual = await importOriginal<typeof eudiTl>()
  return {
    ...actual,
    getEuLotlTrustAnchors: vi.fn(actual.getEuLotlTrustAnchors),
    verifyTrustedListSignature: vi.fn(actual.verifyTrustedListSignature),
  }
})

const EAA_Q = 'http://uri.etsi.org/TrstSvc/Svctype/EAA/Q'
const EAA = 'http://uri.etsi.org/TrstSvc/Svctype/EAA'
const CA_QC = 'http://uri.etsi.org/TrstSvc/Svctype/CA/QC'
const TSA_QTST = 'http://uri.etsi.org/TrstSvc/Svctype/TSA/QTST'
const GRANTED = 'http://uri.etsi.org/TrstSvc/TrustedList/Svcstatus/granted'
const WITHDRAWN = 'http://uri.etsi.org/TrstSvc/TrustedList/Svcstatus/withdrawn'
const RECOGNISED_AT_NATIONAL_LEVEL = 'http://uri.etsi.org/TrstSvc/TrustedList/Svcstatus/recognisedatnationallevel'
const EU_GENERIC = 'http://uri.etsi.org/TrstSvc/TrustedList/TSLType/EUgeneric'
const EU_LIST_OF_LISTS = 'http://uri.etsi.org/TrstSvc/TrustedList/TSLType/EUlistofthelists'
const XML_MIME_TYPE = 'application/vnd.etsi.tsl+xml'

const LOTL_URL = 'https://ec.europa.eu/tools/lotl/eu-lotl.xml'
const DE_URL = 'https://de.example/tl.xml'
const FR_URL = 'https://fr.example/tl.xml'

const DAY_MS = 24 * 60 * 60 * 1000
const DSIG_NS = 'http://www.w3.org/2000/09/xmldsig#'
const EXCLUSIVE_C14N = 'http://www.w3.org/2001/10/xml-exc-c14n#'
const ROOT_END = '</TrustServiceStatusList>'

/**
 * Sign a list with an enveloped XML signature, written out by hand with Node's crypto, so that the fixtures don't
 * come from the library that verifies them. It needs `xml` in canonical form already, as the builders below write it:
 * no declaration, no whitespace between elements, the namespace on the root.
 */
function signXml(xml: string, signer: TestCertificate, algorithm: 'ES256' | 'RS256' = 'ES256'): string {
  const method = algorithm === 'ES256' ? 'ecdsa-sha256' : 'rsa-sha256'
  const signedInfo =
    `<ds:CanonicalizationMethod Algorithm="${EXCLUSIVE_C14N}"></ds:CanonicalizationMethod>` +
    `<ds:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#${method}"></ds:SignatureMethod>` +
    `<ds:Reference URI=""><ds:Transforms>` +
    `<ds:Transform Algorithm="${DSIG_NS}enveloped-signature"></ds:Transform>` +
    `<ds:Transform Algorithm="${EXCLUSIVE_C14N}"></ds:Transform></ds:Transforms>` +
    `<ds:DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"></ds:DigestMethod>` +
    `<ds:DigestValue>${createHash('sha256').update(xml).digest('base64')}</ds:DigestValue></ds:Reference>`
  // The signature is over the canonical SignedInfo, which carries the namespace declaration itself
  const signature = signWithTestKey(
    signer.privateKey,
    algorithm,
    Buffer.from(`<ds:SignedInfo xmlns:ds="${DSIG_NS}">${signedInfo}</ds:SignedInfo>`),
  )
  return (
    xml.slice(0, -ROOT_END.length) +
    `<ds:Signature xmlns:ds="${DSIG_NS}"><ds:SignedInfo>${signedInfo}</ds:SignedInfo>` +
    `<ds:SignatureValue>${Buffer.from(signature).toString('base64')}</ds:SignatureValue>` +
    `<ds:KeyInfo><ds:X509Data><ds:X509Certificate>${signer.base64}</ds:X509Certificate></ds:X509Data></ds:KeyInfo>` +
    `</ds:Signature>${ROOT_END}`
  )
}

type SchemeFields = { sequence?: number; nextUpdate?: string | null }
const inOneYear = new Date(Date.now() + 365 * DAY_MS).toISOString()
const anHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString()

const schemeFields = (tslType: string, { sequence, nextUpdate = inOneYear }: SchemeFields): string =>
  `${sequence === undefined ? '' : `<TSLSequenceNumber>${sequence}</TSLSequenceNumber>`}<TSLType>${tslType}</TSLType>` +
  // A closed list has an empty NextUpdate
  `<NextUpdate>${nextUpdate === null ? '' : `<dateTime>${nextUpdate}</dateTime>`}</NextUpdate>`

type ListedService = { type: string; certificate: string; status?: string }

/** A national Trusted List: one trust service provider per array of services. */
const nationalList = (providers: ListedService[][], scheme: SchemeFields = {}): string =>
  `<TrustServiceStatusList xmlns="http://uri.etsi.org/02231/v2#">` +
  `<SchemeInformation>${schemeFields(EU_GENERIC, scheme)}</SchemeInformation><TrustServiceProviderList>` +
  providers
    .map(
      (services, index) =>
        `<TrustServiceProvider><TSPInformation><TSPName><Name xml:lang="en">Provider ${index + 1}</Name></TSPName>` +
        `</TSPInformation><TSPServices>` +
        services
          .map(
            ({ type, certificate, status = GRANTED }) =>
              `<TSPService><ServiceInformation><ServiceTypeIdentifier>${type}</ServiceTypeIdentifier>` +
              `<ServiceStatus>${status}</ServiceStatus><ServiceDigitalIdentity><DigitalId>` +
              `<X509Certificate>${certificate}</X509Certificate></DigitalId></ServiceDigitalIdentity>` +
              `</ServiceInformation></TSPService>`,
          )
          .join('') +
        `</TSPServices></TrustServiceProvider>`,
    )
    .join('') +
  `</TrustServiceProviderList>${ROOT_END}`

/** A national list with one provider of qualified attestations. */
const qeaaList = (certificate: string, scheme: SchemeFields = {}): string =>
  nationalList([[{ type: EAA_Q, certificate }]], scheme)

type Pointer = { location: string; signers: TestCertificate[]; territory?: string; mimeType?: string; tslType?: string }

const pointer = ({ location, signers, territory, mimeType = XML_MIME_TYPE, tslType = EU_GENERIC }: Pointer): string =>
  `<OtherTSLPointer><ServiceDigitalIdentities>` +
  signers
    .map(
      (signer) =>
        `<ServiceDigitalIdentity><DigitalId><X509Certificate>${signer.base64}</X509Certificate></DigitalId>` +
        `</ServiceDigitalIdentity>`,
    )
    .join('') +
  `</ServiceDigitalIdentities><TSLLocation>${location}</TSLLocation><AdditionalInformation>` +
  `<OtherInformation><TSLType>${tslType}</TSLType></OtherInformation>` +
  (territory ? `<OtherInformation><SchemeTerritory>${territory}</SchemeTerritory></OtherInformation>` : '') +
  `<OtherInformation><ns3:MimeType xmlns:ns3="http://uri.etsi.org/02231/v2/additionaltypes#">${mimeType}` +
  `</ns3:MimeType></OtherInformation></AdditionalInformation></OtherTSLPointer>`

/** The List of Trusted Lists with the given pointers. */
const listOfLists = (pointers: Pointer[], scheme: SchemeFields = {}): string =>
  `<TrustServiceStatusList xmlns="http://uri.etsi.org/02231/v2#"><SchemeInformation>` +
  `${schemeFields(EU_LIST_OF_LISTS, scheme)}<PointersToOtherTSL>${pointers.map(pointer).join('')}</PointersToOtherTSL>` +
  `</SchemeInformation>${ROOT_END}`

const textResponse = (body: string, headers: Record<string, string> = {}): Response =>
  ({ ok: true, status: 200, headers: new Headers(headers), text: () => Promise.resolve(body) }) as unknown as Response
const notFound = (): Response =>
  ({ ok: false, status: 404, headers: new Headers(), text: () => Promise.resolve('') }) as unknown as Response

type Route = string | Response | (() => Response | Promise<Response>)
/** Stub `fetch` by URL: a string body, a Response-like object, or a function producing one; unknown → 404. */
function stubFetch(routes: Record<string, Route>): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn((url: string): Promise<Response> => {
    const route = routes[url]
    if (route == null) return Promise.resolve(notFound())
    if (typeof route === 'string') return Promise.resolve(textResponse(route))
    return Promise.resolve(typeof route === 'function' ? route() : route)
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function buildService(config: { signers?: TestCertificate[]; territories?: string[] } = {}): {
  service: EuTrustAnchorIngestionService
  logger: Logger
} {
  const logger: Logger = createMock<Logger>()
  const agent = createMock<Agent>({
    agencyConfig: {
      euLotlUrl: LOTL_URL,
      euLotlSignerCertificates: (config.signers ?? []).map((signer) => signer.base64),
      euLotlSchemeTerritories: config.territories ?? [],
    },
  })
  return { service: new EuTrustAnchorIngestionService(agent, logger), logger }
}

const entitiesOf = (ingestion: EuListIngestion) =>
  Object.fromEntries(ingestion.lists.map((list) => [list.location, list.entities]))

describe('EuTrustAnchorIngestionService: the List of Trusted Lists and the national lists (ETSI TS 119 612)', () => {
  let commission: TestCertificate
  let deSigner: TestCertificate
  let frSigner: TestCertificate
  let rogue: TestCertificate
  let deProvider: string
  let frProvider: string
  let other: string

  beforeAll(async () => {
    ;[commission, deSigner, frSigner, rogue] = await Promise.all(
      ['EU Commission LOTL Signer', 'DE Scheme Operator', 'FR Scheme Operator', 'Rogue Signer'].map((name) =>
        createTestCertificate(name),
      ),
    )
    ;[deProvider, frProvider, other] = (
      await Promise.all(
        ['DE QEAA Provider', 'FR QEAA Provider', 'Some Other CA'].map((name) => createTestCertificate(name)),
      )
    ).map((certificate) => certificate.base64)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.mocked(eudiTl.getEuLotlTrustAnchors).mockClear()
    vi.mocked(eudiTl.verifyTrustedListSignature).mockClear()
  })

  /** A list of lists that points to the German and the French list, signed by the Commission. */
  const twoStates = (scheme: SchemeFields = {}): string =>
    signXml(
      listOfLists(
        [
          { location: DE_URL, signers: [deSigner], territory: 'DE' },
          { location: FR_URL, signers: [frSigner], territory: 'FR' },
        ],
        scheme,
      ),
      commission,
    )

  test('verifies the list of lists and each national list, and returns the providers of qualified attestations', async () => {
    stubFetch({
      [LOTL_URL]: twoStates(),
      [DE_URL]: signXml(qeaaList(deProvider), deSigner),
      [FR_URL]: signXml(qeaaList(frProvider, { nextUpdate: null }), frSigner),
    })
    const { service, logger } = buildService({ signers: [commission] })

    const ingestion = await service.ingestLotl()

    expect(ingestion.failed).toEqual([])
    expect(ingestion.lists).toEqual([
      { location: DE_URL, nextUpdate: new Date(inOneYear), entities: [{ category: 'qeaa', issuance: [deProvider] }] },
      // A closed list has no NextUpdate
      { location: FR_URL, nextUpdate: undefined, entities: [{ category: 'qeaa', issuance: [frProvider] }] },
    ])
    expect(logger.warn).not.toHaveBeenCalled()
  })

  test('verifies RSA signatures, which the live lists carry', async () => {
    const [rsaCommission, rsaOperator] = await Promise.all([
      createTestCertificate('RSA LOTL Signer', { keyType: 'RSA' }),
      createTestCertificate('RSA Scheme Operator', { keyType: 'RSA' }),
    ])
    stubFetch({
      [LOTL_URL]: signXml(
        listOfLists([{ location: DE_URL, signers: [rsaOperator], territory: 'DE' }]),
        rsaCommission,
        'RS256',
      ),
      [DE_URL]: signXml(qeaaList(deProvider), rsaOperator, 'RS256'),
    })
    const { service } = buildService({ signers: [rsaCommission] })

    expect(entitiesOf(await service.ingestLotl())).toEqual({ [DE_URL]: [{ category: 'qeaa', issuance: [deProvider] }] })
  })

  describe('the signers of the list of lists', () => {
    test('are the set shipped in @owf/eudi-tl when EU_LOTL_SIGNER_CERTIFICATES is unset', async () => {
      const shipped = vi.mocked(eudiTl.getEuLotlTrustAnchors)
      // The shipped set is the European Commission's: real certificates, whose keys no test has
      expect(shipped().length).toBeGreaterThan(0)
      stubFetch({ [LOTL_URL]: twoStates() })
      const { service } = buildService()
      await expect(service.ingestLotl()).rejects.toThrow(/not among the configured trust anchors/)

      // With the test's signer as the shipped set, the same list is accepted
      shipped.mockReturnValueOnce([Uint8Array.from(Buffer.from(commission.base64, 'base64'))])
      stubFetch({ [LOTL_URL]: twoStates(), [DE_URL]: signXml(qeaaList(deProvider), deSigner) })
      expect((await service.ingestLotl()).lists.map((list) => list.location)).toEqual([DE_URL])
    })

    test('are replaced, not extended, by EU_LOTL_SIGNER_CERTIFICATES', async () => {
      const shipped = vi.mocked(eudiTl.getEuLotlTrustAnchors)
      shipped.mockClear()
      // Even if the list is signed by a certificate of the shipped set, only the configured one counts
      shipped.mockReturnValue([Uint8Array.from(Buffer.from(commission.base64, 'base64'))])
      try {
        stubFetch({ [LOTL_URL]: twoStates() })
        const configured = buildService({ signers: [rogue] })
        await expect(configured.service.ingestLotl()).rejects.toThrow(/not among the configured trust anchors/)
        expect(shipped).not.toHaveBeenCalled()

        stubFetch({ [LOTL_URL]: signXml(listOfLists([]), rogue) })
        expect(await configured.service.ingestLotl()).toEqual({ lists: [], failed: [] })
      } finally {
        shipped.mockReset()
      }
    })
  })

  test('the validity of a signer is checked whatever its key: one with an RSASSA-PSS key, which Credo cannot read', async () => {
    stubFetch({ [LOTL_URL]: signXml(listOfLists([]), commission) })
    const { service } = buildService({ signers: [commission] })
    // There is no private key to that certificate, so the package's answer names it as the signer
    const signedBy = () =>
      vi
        .mocked(eudiTl.verifyTrustedListSignature)
        .mockResolvedValueOnce({ signerCertificateBase64: RSA_PSS_KEY_CERTIFICATE })
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2027-01-15T00:00:00Z'))
      signedBy()
      expect(await service.ingestLotl()).toEqual({ lists: [], failed: [] })

      vi.setSystemTime(new Date('2027-08-15T00:00:00Z'))
      signedBy()
      await expect(service.ingestLotl()).rejects.toThrow(
        /German Trusted List Signer 15.* is not valid now: it is valid from 2025-06-26.* to 2027-07-31/,
      )
    } finally {
      vi.useRealTimers()
    }
  })

  describe('the list of lists fails as a whole', () => {
    test('when it is not signed by a pinned signer', async () => {
      stubFetch({ [LOTL_URL]: twoStates(), [DE_URL]: signXml(qeaaList(deProvider), deSigner) })
      const fetchMock = vi.mocked(fetch)
      const { service } = buildService({ signers: [rogue] })

      await expect(service.ingestLotl()).rejects.toThrow(
        /EU List of Trusted Lists .* was not accepted: .*not among the configured trust anchors/,
      )
      // No national list is read on the word of an untrusted list of lists
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    test('when its content was changed after signing', async () => {
      stubFetch({ [LOTL_URL]: twoStates().replace(DE_URL, 'https://attacker.example/tl.xml') })
      const { service } = buildService({ signers: [commission] })

      // The reason is in the cause of the package's error, which the message does not carry
      await expect(service.ingestLotl()).rejects.toThrow(/Invalid digest/)
    })

    test('when the certificate that signed it has expired', async () => {
      const expired = await createTestCertificate('Expired LOTL Signer', {
        notBefore: new Date(Date.now() - 30 * DAY_MS),
        notAfter: new Date(Date.now() - DAY_MS),
      })
      stubFetch({
        [LOTL_URL]: signXml(listOfLists([{ location: DE_URL, signers: [deSigner], territory: 'DE' }]), expired),
      })
      const { service } = buildService({ signers: [expired] })

      await expect(service.ingestLotl()).rejects.toThrow(/certificate that signed the list .* is not valid now/)
    })

    test('when it is another list signed by the pinned signer, not the list of lists', async () => {
      // A national list at the configured location: its signature is fine, but it has no say over other lists
      stubFetch({ [LOTL_URL]: signXml(qeaaList(deProvider), commission) })
      const { service } = buildService({ signers: [commission] })

      await expect(service.ingestLotl()).rejects.toThrow(/not a conforming EU List of Trusted Lists/)
    })

    test('when it is past its NextUpdate', async () => {
      stubFetch({ [LOTL_URL]: twoStates({ nextUpdate: anHourAgo }) })
      const { service } = buildService({ signers: [commission] })

      await expect(service.ingestLotl()).rejects.toThrow(/is stale: its NextUpdate .* has passed/)
    })

    test('when it is not well-formed XML, without the parser error escaping as it is', async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      try {
        stubFetch({ [LOTL_URL]: twoStates().replace('</SchemeInformation>', '</SchemeInformatio>') })
        const { service } = buildService({ signers: [commission] })

        await expect(service.ingestLotl()).rejects.toThrow(
          /EU List of Trusted Lists .* was not accepted: .*tag mismatch/,
        )
      } finally {
        consoleError.mockRestore()
      }
    })

    test('when it cannot be fetched', async () => {
      stubFetch({})
      const { service } = buildService({ signers: [commission] })

      await expect(service.ingestLotl()).rejects.toThrow(/HTTP 404/)
    })
  })

  describe('a national list fails alone', () => {
    const ingestWithFrenchList = async (frenchList: Route) => {
      stubFetch({ [LOTL_URL]: twoStates(), [DE_URL]: signXml(qeaaList(deProvider), deSigner), [FR_URL]: frenchList })
      const { service, logger } = buildService({ signers: [commission] })
      const ingestion = await service.ingestLotl()
      // The German list is there in every case
      expect(entitiesOf(ingestion)).toEqual({ [DE_URL]: [{ category: 'qeaa', issuance: [deProvider] }] })
      return { ingestion, logger }
    }

    test('when its signer is not the one the list of lists publishes for it, and is logged with its territory', async () => {
      const { ingestion, logger } = await ingestWithFrenchList(signXml(qeaaList(frProvider), rogue))

      expect(ingestion.failed).toEqual([
        { location: FR_URL, territory: 'FR', reason: expect.stringMatching(/not among the configured trust anchors/) },
      ])
      expect(logger.warn).toHaveBeenCalledWith(
        { failed: ingestion.failed, accepted: 1, total: 2 },
        expect.stringMatching(/1 of 2 national list\(s\) were not accepted/),
      )
    })

    test('when it is signed by the signer of another list, or of the list of lists', async () => {
      for (const signer of [deSigner, commission]) {
        const { ingestion } = await ingestWithFrenchList(signXml(qeaaList(frProvider), signer))
        expect(ingestion.failed).toHaveLength(1)
      }
    })

    test('when its content was changed after signing', async () => {
      const tampered = signXml(qeaaList(frProvider), frSigner).replace(frProvider, other)
      const { ingestion } = await ingestWithFrenchList(tampered)

      expect(ingestion.failed).toEqual([
        { location: FR_URL, territory: 'FR', reason: expect.stringMatching(/Invalid digest/) },
      ])
    })

    test('when the certificate that signed it has expired', async () => {
      const expired = await createTestCertificate('Expired FR Scheme Operator', {
        notBefore: new Date(Date.now() - 30 * DAY_MS),
        notAfter: new Date(Date.now() - DAY_MS),
      })
      stubFetch({
        [LOTL_URL]: signXml(listOfLists([{ location: FR_URL, signers: [expired], territory: 'FR' }]), commission),
        [FR_URL]: signXml(qeaaList(frProvider), expired),
      })
      const { service } = buildService({ signers: [commission] })

      const ingestion = await service.ingestLotl()

      expect(ingestion.lists).toEqual([])
      expect(ingestion.failed).toEqual([
        { location: FR_URL, territory: 'FR', reason: expect.stringMatching(/is not valid now/) },
      ])
    })

    test('when it is not well-formed XML', async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      try {
        const malformed = signXml(qeaaList(frProvider), frSigner).replace('</ServiceStatus>', '</ServiceStatu>')
        const { ingestion } = await ingestWithFrenchList(malformed)

        // xmldom's ParseError, which is no error class of the package
        expect(ingestion.failed).toEqual([
          { location: FR_URL, territory: 'FR', reason: expect.stringMatching(/tag mismatch/) },
        ])
      } finally {
        consoleError.mockRestore()
      }
    })

    test('when the list of lists publishes no signer for it, without being fetched', async () => {
      const fetchMock = stubFetch({
        [LOTL_URL]: signXml(listOfLists([{ location: FR_URL, signers: [], territory: 'FR' }]), commission),
        [FR_URL]: signXml(qeaaList(frProvider), frSigner),
      })
      const { service } = buildService({ signers: [commission] })

      const ingestion = await service.ingestLotl()

      expect(ingestion.failed).toEqual([
        { location: FR_URL, territory: 'FR', reason: expect.stringMatching(/publishes no signer certificate/) },
      ])
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    test('when it cannot be fetched, declares or streams too large a body, or times out', async () => {
      const unreachable = await ingestWithFrenchList(notFound())
      expect(unreachable.ingestion.failed[0].reason).toMatch(/HTTP 404/)

      const declared = await ingestWithFrenchList(
        textResponse(signXml(qeaaList(frProvider), frSigner), { 'content-length': String(21 * 1024 * 1024) }),
      )
      expect(declared.ingestion.failed[0].reason).toMatch(/too large: 22020096 bytes declared/)

      const timedOut = await ingestWithFrenchList(() =>
        Promise.reject(Object.assign(new Error('The operation was aborted'), { name: 'TimeoutError' })),
      )
      expect(timedOut.ingestion.failed[0].reason).toMatch(/timed out after 15000 ms/)
    })

    test('when its streamed body exceeds the limit, which abandons the stream', async () => {
      // 3 × 16 KB chunks against a 32 KB limit: the list of lists and the German list (a few KB) fit
      const oversized = new ReadableStream<Uint8Array>({
        start(controller) {
          for (let chunk = 0; chunk < 3; chunk += 1) controller.enqueue(new Uint8Array(16 * 1024))
          controller.close()
        },
      })
      stubFetch({
        [LOTL_URL]: twoStates(),
        [DE_URL]: signXml(qeaaList(deProvider), deSigner),
        [FR_URL]: { ok: true, status: 200, headers: new Headers(), body: oversized } as unknown as Response,
      })
      const { service } = buildService({ signers: [commission] })
      service.limits = { ...service.limits, trustedListBytes: 32 * 1024 }

      const ingestion = await service.ingestLotl()

      expect(ingestion.lists.map((list) => list.location)).toEqual([DE_URL])
      expect(ingestion.failed[0].reason).toMatch(/more than 32768 bytes/)
    })

    test('when it is past its NextUpdate; within the grace it is still accepted', async () => {
      const stale = await ingestWithFrenchList(signXml(qeaaList(frProvider, { nextUpdate: anHourAgo }), frSigner))
      expect(stale.ingestion.failed[0].reason).toMatch(/is stale: its NextUpdate .* has passed/)

      const twoMinutesAgo = new Date(Date.now() - 2 * 60 * 1000).toISOString()
      stubFetch({
        [LOTL_URL]: twoStates(),
        [DE_URL]: signXml(qeaaList(deProvider), deSigner),
        [FR_URL]: signXml(qeaaList(frProvider, { nextUpdate: twoMinutesAgo }), frSigner),
      })
      const { service } = buildService({ signers: [commission] })
      expect((await service.ingestLotl()).failed).toEqual([])
    })

    test('when its NextUpdate is not a date', async () => {
      const { ingestion } = await ingestWithFrenchList(signXml(qeaaList(frProvider, { nextUpdate: 'soon' }), frSigner))

      expect(ingestion.failed[0].reason).toMatch(/NextUpdate that is not a date/)
    })

    test('when its sequence number is below the last accepted one; an equal or higher one is accepted', async () => {
      const { service } = buildService({ signers: [commission] })
      const traverse = async (sequence: number) => {
        stubFetch({
          [LOTL_URL]: signXml(listOfLists([{ location: DE_URL, signers: [deSigner], territory: 'DE' }]), commission),
          [DE_URL]: signXml(qeaaList(deProvider, { sequence }), deSigner),
        })
        return service.ingestLotl()
      }

      expect((await traverse(10)).lists).toHaveLength(1)
      const replayed = await traverse(9)
      expect(replayed.lists).toEqual([])
      expect(replayed.failed[0].reason).toMatch(/went back: got 9, last accepted 10/)
      expect((await traverse(10)).lists).toHaveLength(1)
      expect((await traverse(11)).lists).toHaveLength(1)
    })
  })

  describe('which pointers are followed', () => {
    test('only those to XML lists that are not the list of lists itself', async () => {
      const fetchMock = stubFetch({
        [LOTL_URL]: signXml(
          listOfLists([
            { location: LOTL_URL, signers: [commission], territory: 'EU', tslType: EU_LIST_OF_LISTS },
            {
              location: 'https://ec.example/pivot.xml',
              signers: [commission],
              territory: 'EU',
              tslType: EU_LIST_OF_LISTS,
            },
            {
              location: 'https://de.example/tl.pdf',
              signers: [deSigner],
              territory: 'DE',
              mimeType: 'application/pdf',
            },
            { location: DE_URL, signers: [deSigner], territory: 'DE' },
          ]),
          commission,
        ),
        [DE_URL]: signXml(qeaaList(deProvider), deSigner),
      })
      const { service } = buildService({ signers: [commission] })

      const ingestion = await service.ingestLotl()

      expect(ingestion).toEqual({
        lists: [
          { location: DE_URL, nextUpdate: expect.any(Date), entities: [{ category: 'qeaa', issuance: [deProvider] }] },
        ],
        failed: [],
      })
      expect(fetchMock.mock.calls.map(([url]) => url as string)).toEqual([LOTL_URL, DE_URL])
    })

    test('only those of the territories in EU_LOTL_SCHEME_TERRITORIES, when it names any', async () => {
      const fetchMock = stubFetch({
        [LOTL_URL]: signXml(
          listOfLists([
            { location: DE_URL, signers: [deSigner], territory: 'DE' },
            { location: FR_URL, signers: [frSigner], territory: 'FR' },
            { location: 'https://nowhere.example/tl.xml', signers: [frSigner] },
          ]),
          commission,
        ),
        [DE_URL]: signXml(qeaaList(deProvider), deSigner),
        [FR_URL]: signXml(qeaaList(frProvider), frSigner),
      })
      const { service } = buildService({ signers: [commission], territories: ['de'] })

      expect((await service.ingestLotl()).lists.map((list) => list.location)).toEqual([DE_URL])
      expect(fetchMock.mock.calls.map(([url]) => url as string)).toEqual([LOTL_URL, DE_URL])
    })

    test('a list is verified against the signers of its own pointer, not of its territory', async () => {
      const secondUrl = 'https://de.example/second-tl.xml'
      stubFetch({
        [LOTL_URL]: signXml(
          listOfLists([
            { location: DE_URL, signers: [deSigner], territory: 'DE' },
            { location: secondUrl, signers: [frSigner], territory: 'DE' },
          ]),
          commission,
        ),
        [DE_URL]: signXml(qeaaList(deProvider), deSigner),
        // Signed by the signer of the first German pointer
        [secondUrl]: signXml(qeaaList(other), deSigner),
      })
      const { service } = buildService({ signers: [commission] })

      const ingestion = await service.ingestLotl()

      expect(ingestion.lists.map((list) => list.location)).toEqual([DE_URL])
      expect(ingestion.failed.map((failure) => failure.location)).toEqual([secondUrl])
    })
  })

  describe('which services become anchors', () => {
    test('only granted services that issue qualified attestations: no certificate authority, no time stamping', async () => {
      const certificates = (
        await Promise.all(
          [
            'Withdrawn QEAA',
            'Qualified CA',
            'Time Stamping',
            'Non-qualified EAA',
            'Second QEAA',
            'Nationally Recognised QEAA',
          ].map((name) => createTestCertificate(name)),
        )
      ).map((certificate) => certificate.base64)
      const [withdrawn, qualifiedCa, timeStamping, plainEaa, secondQeaa, recognised] = certificates
      stubFetch({
        [LOTL_URL]: signXml(listOfLists([{ location: DE_URL, signers: [deSigner], territory: 'DE' }]), commission),
        [DE_URL]: signXml(
          nationalList([
            [
              { type: EAA_Q, certificate: deProvider },
              { type: EAA_Q, certificate: withdrawn, status: WITHDRAWN },
              // Not a status of a qualified service, although the package counts it as active
              { type: EAA_Q, certificate: recognised, status: RECOGNISED_AT_NATIONAL_LEVEL },
              { type: CA_QC, certificate: qualifiedCa },
              { type: EAA_Q, certificate: secondQeaa },
            ],
            // A provider without such a service gives no entity
            [
              { type: CA_QC, certificate: qualifiedCa },
              { type: TSA_QTST, certificate: timeStamping },
              { type: EAA, certificate: plainEaa },
            ],
            [{ type: EAA_Q, certificate: other }],
          ]),
          deSigner,
        ),
      })
      const { service } = buildService({ signers: [commission] })

      expect(entitiesOf(await service.ingestLotl())).toEqual({
        [DE_URL]: [
          { category: 'qeaa', issuance: [deProvider, secondQeaa] },
          { category: 'qeaa', issuance: [other] },
        ],
      })
    })

    test('a certificate that cannot be parsed is dropped alone and logged', async () => {
      const garbage = Buffer.from('not a certificate').toString('base64')
      stubFetch({
        [LOTL_URL]: signXml(listOfLists([{ location: DE_URL, signers: [deSigner], territory: 'DE' }]), commission),
        [DE_URL]: signXml(
          nationalList([
            [
              { type: EAA_Q, certificate: garbage },
              { type: EAA_Q, certificate: deProvider },
            ],
            [{ type: EAA_Q, certificate: garbage }],
          ]),
          deSigner,
        ),
      })
      const { service, logger } = buildService({ signers: [commission] })

      const ingestion = await service.ingestLotl()

      expect(ingestion.failed).toEqual([])
      expect(entitiesOf(ingestion)).toEqual({ [DE_URL]: [{ category: 'qeaa', issuance: [deProvider] }] })
      expect(logger.warn).toHaveBeenCalledWith(
        { dropped: expect.any(Array) },
        expect.stringMatching(/2 certificate\(s\) could not be parsed/),
      )
    })
  })

  describe('fetching', () => {
    test('every document is fetched with a timeout signal', async () => {
      const fetchMock = stubFetch({ [LOTL_URL]: twoStates(), [DE_URL]: signXml(qeaaList(deProvider), deSigner) })
      const { service } = buildService({ signers: [commission] })

      await service.ingestLotl()

      expect(fetchMock).toHaveBeenCalledTimes(3)
      for (const call of fetchMock.mock.calls) {
        expect((call[1] as { signal: unknown }).signal).toBeInstanceOf(AbortSignal)
      }
    })

    test('no two national lists are in flight at once: each is fetched, verified and read before the next', async () => {
      const territories = ['AT', 'BE', 'CZ', 'DK', 'EE', 'FI']
      const signers = await Promise.all(territories.map((territory) => createTestCertificate(`${territory} Operator`)))
      const urlOf = (territory: string) => `https://${territory.toLowerCase()}.example/tl.xml`
      let inFlight = 0
      let maxInFlight = 0
      const tracked = async <T>(work: () => Promise<T>): Promise<T> => {
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        try {
          await new Promise((resolve) => setTimeout(resolve, 3))
          return await work()
        } finally {
          inFlight -= 1
        }
      }

      const routes: Record<string, Route> = {
        [LOTL_URL]: signXml(
          listOfLists(
            territories.map((territory, index) => ({
              location: urlOf(territory),
              signers: [signers[index]],
              territory,
            })),
          ),
          commission,
        ),
      }
      territories.forEach((territory, index) => {
        const list = signXml(qeaaList(deProvider), signers[index])
        routes[urlOf(territory)] = () => tracked(() => Promise.resolve(textResponse(list)))
      })
      stubFetch(routes)
      const { verifyTrustedListSignature: actualVerify } = await vi.importActual<typeof eudiTl>('@owf/eudi-tl')
      const verify = vi.mocked(eudiTl.verifyTrustedListSignature)
      verify.mockImplementation((...parameters) => tracked(() => actualVerify(...parameters)))
      const { service } = buildService({ signers: [commission] })

      try {
        expect((await service.ingestLotl()).lists).toHaveLength(6)
      } finally {
        verify.mockImplementation(actualVerify)
      }
      // The list of lists and the six national lists
      expect(verify).toHaveBeenCalledTimes(7)
      expect(maxInFlight).toBe(1)
    })
  })
})
