import type { EuLoteSource } from 'config/agent'

import { createHash } from 'node:crypto'

import { createMock } from '@golevelup/ts-vitest'

import { Agent } from 'common/agent'
import { Logger } from 'common/logger'
import { ManagedCertificateService, X509SignerService } from 'x509-signing'

import { startInMemoryAgent } from '../../__tests__/in-memory-agent'
import { createTestCertificate, signWithTestKey, TestCertificate } from '../../__tests__/test-certificates'
import { EuListIngestion, EuTrustAnchorIngestionService } from '../eu-trust-anchor-ingestion.service'
import { IACA_REGISTRY_RECORD_TYPE } from '../iaca-registry'
import { SchemeTrustListService } from '../scheme-trust-list.service'

const PID_ISSUANCE = 'http://uri.etsi.org/19602/SvcType/PID/Issuance'
const PID_REVOCATION = 'http://uri.etsi.org/19602/SvcType/PID/Revocation'
const PUB_EAA_ISSUANCE = 'http://uri.etsi.org/19602/SvcType/PubEAA/Issuance'
const PUB_EAA_REVOCATION = 'http://uri.etsi.org/19602/SvcType/PubEAA/Revocation'
/** In `@owf/eudi-lote`'s EAA providers profile, but not a service type of ETSI TS 119 602. */
const EAA_ISSUANCE = 'http://uri.etsi.org/19602/SvcType/EAA/Issuance'
const WRPAC_ISSUANCE = 'http://uri.etsi.org/19602/SvcType/WRPAC/Issuance'
const WALLET_SOLUTION_ISSUANCE = 'http://uri.etsi.org/19602/SvcType/WalletSolution/Issuance'
const TL_EAA = 'http://uri.etsi.org/TrstSvc/Svctype/EAA'
const PUB_EAA_NOTIFIED = 'http://uri.etsi.org/19602/PubEAAProvidersList/SvcStatus/notified'
const PUB_EAA_WITHDRAWN = 'http://uri.etsi.org/19602/PubEAAProvidersList/SvcStatus/withdrawn'

const LOTE_URL = 'https://ec.example/lote/pid-providers.json'
const SECOND_LOTE_URL = 'https://ec.example/lote/pub-eaa-providers.json'

const DAY_MS = 24 * 60 * 60 * 1000

type Service = { type: string; certificates: string[]; status?: string }
type Document = { LoTE: { ListAndSchemeInformation: Record<string, unknown>; TrustedEntitiesList: unknown[] } }

const service = ({ type, certificates, status }: Service) => ({
  ServiceInformation: {
    ServiceName: [{ lang: 'en', value: 'Service' }],
    ServiceTypeIdentifier: type,
    ...(status ? { ServiceStatus: status, StatusStartingTime: new Date().toISOString() } : {}),
    ServiceDigitalIdentity: { X509Certificates: certificates.map((val) => ({ val })) },
  },
})

const schemeInformation = (profile: Record<string, unknown>, overrides: Record<string, unknown>) => ({
  LoTEVersionIdentifier: 1,
  LoTESequenceNumber: 1,
  SchemeOperatorName: [{ lang: 'en', value: 'Test Scheme Operator' }],
  SchemeTerritory: 'EU',
  ListIssueDateTime: new Date().toISOString(),
  NextUpdate: new Date(Date.now() + 30 * DAY_MS).toISOString(),
  ...profile,
  ...overrides,
})

/** An EU PID Providers List as ETSI TS 119 602 Annex D profiles it: one entity per array of services. */
const pidProvidersList = (entities: Service[][], overrides: Record<string, unknown> = {}): Document => ({
  LoTE: {
    ListAndSchemeInformation: schemeInformation(
      {
        LoTEType: 'http://uri.etsi.org/19602/LoTEType/EUPIDProvidersList',
        StatusDeterminationApproach: 'http://uri.etsi.org/19602/PIDProvidersList/StatusDetn/EU',
        SchemeTypeCommunityRules: [{ lang: 'en', uriValue: 'http://uri.etsi.org/19602/PIDProviders/schemerules/EU' }],
      },
      overrides,
    ),
    TrustedEntitiesList: entities.map((services, index) => ({
      TrustedEntityInformation: {
        TEName: [{ lang: 'en', value: `PID provider ${index + 1}` }],
        TEAddress: { TEPostalAddress: [], TEElectronicAddress: [] },
        TEInformationURI: [{ lang: 'en', uriValue: 'http://uri.etsi.org/19602/ListOfTrustedEntities/PIDProvider/DE' }],
      },
      TrustedEntityServices: services.map(service),
    })),
  },
})

/** An EU Pub-EAA Providers List (Annex H), whose services carry a status. */
const pubEaaProvidersList = (entities: Service[][]): Document => ({
  LoTE: {
    ListAndSchemeInformation: schemeInformation(
      {
        LoTEType: 'http://uri.etsi.org/19602/LoTEType/EUPubEAAProvidersList',
        StatusDeterminationApproach: 'http://uri.etsi.org/19602/PubEAAProvidersList/StatusDetn/EU',
        SchemeTypeCommunityRules: [
          { lang: 'en', uriValue: 'http://uri.etsi.org/19602/PubEAAProvidersList/schemerules/EU' },
        ],
        HistoricalInformationPeriod: 65535,
      },
      {},
    ),
    TrustedEntitiesList: entities.map((services, index) => ({
      TrustedEntityInformation: {
        TEName: [{ lang: 'en', value: `Pub-EAA provider ${index + 1}` }],
        TEAddress: {
          TEPostalAddress: [],
          TEElectronicAddress: [
            { lang: 'en', uriValue: 'http://uri.etsi.org/19602/ListOfTrustedEntities/PubEAAProvider/DE' },
          ],
        },
      },
      TrustedEntityServices: services.map((entry) => service({ status: PUB_EAA_NOTIFIED, ...entry })),
    })),
  },
})

/** A list that claims no EU profile: the given type, and whatever services the test names. */
const otherList = (loteType: string, entities: Service[][]): Document => ({
  LoTE: {
    ListAndSchemeInformation: schemeInformation({ LoTEType: loteType }, {}),
    TrustedEntitiesList: entities.map((services, index) => ({
      TrustedEntityInformation: {
        TEName: [{ lang: 'en', value: `Entity ${index + 1}` }],
        TEAddress: { TEPostalAddress: [], TEElectronicAddress: [] },
      },
      TrustedEntityServices: services.map(service),
    })),
  },
})

const base64url = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url')
const digestOf = (certificate: TestCertificate, algorithm: string): string =>
  createHash(algorithm).update(Buffer.from(certificate.base64, 'base64')).digest('base64url')

/** A compact JWS over `payload` with exactly the given protected header, signed with the signer's key. */
function sign(payload: unknown, signer: TestCertificate, header: Record<string, unknown>): string {
  const signingInput = `${base64url(header)}.${base64url(payload)}`
  const signature = signWithTestKey(signer.privateKey, header.alg as string, Buffer.from(signingInput))
  return `${signingInput}.${Buffer.from(signature).toString('base64url')}`
}

const iat = () => Math.floor(Date.now() / 1000)
/** The header of the French playground lists. */
const es256Header = (signer: TestCertificate) => ({
  alg: 'ES256',
  typ: 'JOSE+JSON',
  kid: digestOf(signer, 'sha256'),
  x5c: [signer.base64],
  'x5t#S256': digestOf(signer, 'sha256'),
  iat: iat(),
})
/** The header of the European Commission's acceptance lists. */
const rs512Header = (signer: TestCertificate) => ({
  alg: 'RS512',
  typ: 'jose',
  kid: 'list-signer',
  x5c: [signer.base64],
  'x5t#o': { digAlg: 'S512', digVal: digestOf(signer, 'sha512') },
  iat: iat(),
})

const textResponse = (body: string, headers: Record<string, string> = {}): Response =>
  ({ ok: true, status: 200, headers: new Headers(headers), text: () => Promise.resolve(body) }) as unknown as Response

type Route = string | Response | (() => Response | Promise<Response>)
/** Stub `fetch` by URL: a string body, a Response-like object, or a function producing one; unknown → 404. */
function stubFetch(routes: Record<string, Route>): void {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string): Promise<Response> => {
      const route = routes[url]
      if (route == null) {
        return Promise.resolve({
          ok: false,
          status: 404,
          headers: new Headers(),
          text: () => Promise.resolve(''),
        } as unknown as Response)
      }
      if (typeof route === 'string') return Promise.resolve(textResponse(route))
      return Promise.resolve(typeof route === 'function' ? route() : route)
    }),
  )
}

function buildService(sources: Partial<EuLoteSource>[]): { service: EuTrustAnchorIngestionService; logger: Logger } {
  const logger: Logger = createMock<Logger>()
  const agent = createMock<Agent>({
    agencyConfig: {
      euLoteSources: sources.map((source) => ({
        url: LOTE_URL,
        signerCertificates: [],
        validation: 'profile',
        ...source,
      })),
    },
  })
  return { service: new EuTrustAnchorIngestionService(agent, logger), logger }
}

const reasonsOf = (ingestion: EuListIngestion): string[] => ingestion.failed.map((failure) => failure.reason)

describe('EuTrustAnchorIngestionService: Lists of Trusted Entities (ETSI TS 119 602)', () => {
  let operator: TestCertificate
  let otherOperator: TestCertificate
  let rsaOperator: TestCertificate
  let pid: string
  let pidStatus: string
  let pubEaa: string
  let other: string

  beforeAll(async () => {
    ;[operator, otherOperator, rsaOperator] = await Promise.all([
      createTestCertificate('Test Scheme Operator'),
      createTestCertificate('Another Scheme Operator'),
      createTestCertificate('RSA Scheme Operator', { keyType: 'RSA' }),
    ])
    ;[pid, pidStatus, pubEaa, other] = (
      await Promise.all(
        ['PID Provider', 'PID Status Signer', 'Pub-EAA Provider', 'Some Other CA'].map((name) =>
          createTestCertificate(name),
        ),
      )
    ).map((certificate) => certificate.base64)
  })

  afterEach(() => vi.unstubAllGlobals())

  /** Ingest one list, signed by `signer` with the French header, from a source pinned to `operator`. */
  const ingestOne = async (document: Document, source: Partial<EuLoteSource> = {}, signer = operator) => {
    stubFetch({ [LOTE_URL]: sign(document, signer, es256Header(signer)) })
    const { service, logger } = buildService([{ signerCertificates: [operator.base64], ...source }])
    return { ingestion: await service.ingestLote(), logger }
  }

  describe('the signature', () => {
    test('accepts an ES256 list with `typ: JOSE+JSON`, `x5c` and `x5t#S256`', async () => {
      const { ingestion } = await ingestOne(pidProvidersList([[{ type: PID_ISSUANCE, certificates: [pid] }]]))

      expect(ingestion.failed).toEqual([])
      expect(ingestion.lists).toEqual([
        { location: LOTE_URL, nextUpdate: expect.any(Date), entities: [{ category: 'pid', issuance: [pid] }] },
      ])
    })

    test('accepts an RS512 list with `typ: jose`, `x5c` and `x5t#o`, which Credo with Askar could not verify', async () => {
      const document = pidProvidersList([[{ type: PID_ISSUANCE, certificates: [pid] }]])
      stubFetch({ [LOTE_URL]: sign(document, rsaOperator, rs512Header(rsaOperator)) })
      const { service } = buildService([{ signerCertificates: [rsaOperator.base64] }])

      const ingestion = await service.ingestLote()

      expect(ingestion.failed).toEqual([])
      expect(ingestion.lists[0].entities).toEqual([{ category: 'pid', issuance: [pid] }])
    })

    test.each([
      ['ES256', 'P-256'],
      ['ES384', 'P-384'],
      ['ES512', 'P-521'],
      ['RS256', 'RSA'],
      ['RS384', 'RSA'],
      ['RS512', 'RSA'],
      ['PS256', 'RSA'],
      ['PS384', 'RSA'],
      ['PS512', 'RSA'],
    ] as const)('verifies a %s signature with the %s key of the pinned certificate', async (alg, keyType) => {
      const signer = keyType === 'RSA' ? rsaOperator : await createTestCertificate(`${keyType} Operator`, { keyType })
      const document = pidProvidersList([[{ type: PID_ISSUANCE, certificates: [pid] }]])
      const { service } = buildService([{ signerCertificates: [signer.base64] }])

      stubFetch({ [LOTE_URL]: sign(document, signer, { alg, x5c: [signer.base64], iat: iat() }) })
      expect((await service.ingestLote()).failed).toEqual([])

      // One changed byte of the signature
      const [header, payload, signature] = sign(document, signer, { alg, x5c: [signer.base64], iat: iat() }).split('.')
      const bytes = Buffer.from(signature, 'base64url')
      bytes[bytes.length - 1] ^= 0x01
      stubFetch({ [LOTE_URL]: `${header}.${payload}.${bytes.toString('base64url')}` })
      expect((await service.ingestLote()).lists).toEqual([])
    })

    test.each([
      ['x5t#S256', (signer: TestCertificate) => ({ 'x5t#S256': digestOf(signer, 'sha256') })],
      ['x5t#o', (signer: TestCertificate) => ({ 'x5t#o': { digAlg: 'S512', digVal: digestOf(signer, 'sha512') } })],
    ])('finds the pinned signer of a list without `x5c` by its `%s`', async (_name, digestHeader) => {
      const document = pidProvidersList([[{ type: PID_ISSUANCE, certificates: [pid] }]])
      const { service } = buildService([{ signerCertificates: [otherOperator.base64, operator.base64] }])

      stubFetch({ [LOTE_URL]: sign(document, operator, { alg: 'ES256', iat: iat(), ...digestHeader(operator) }) })
      expect((await service.ingestLote()).lists).toHaveLength(1)

      // The digest names a pinned certificate, but the key that signed is another one
      stubFetch({ [LOTE_URL]: sign(document, otherOperator, { alg: 'ES256', iat: iat(), ...digestHeader(operator) }) })
      const forged = await service.ingestLote()
      expect(forged.lists).toEqual([])
      expect(reasonsOf(forged)).toEqual([
        expect.stringMatching(/does not verify with the key of the pinned certificate/),
      ])
    })

    test('refuses a list signed by a signer that is not pinned', async () => {
      const { ingestion } = await ingestOne(
        pidProvidersList([[{ type: PID_ISSUANCE, certificates: [pid] }]]),
        {},
        otherOperator,
      )

      expect(ingestion.lists).toEqual([])
      expect(ingestion.failed).toEqual([
        { location: LOTE_URL, reason: expect.stringMatching(/not signed with a certificate pinned for it/) },
      ])
    })

    test('refuses a list signed by the signer that is pinned for another source', async () => {
      const first = pidProvidersList([[{ type: PID_ISSUANCE, certificates: [pid] }]])
      const second = pubEaaProvidersList([[{ type: PUB_EAA_ISSUANCE, certificates: [pubEaa] }]])
      stubFetch({
        [LOTE_URL]: sign(first, operator, es256Header(operator)),
        // The signer of the first source signs the list of the second one
        [SECOND_LOTE_URL]: sign(second, operator, es256Header(operator)),
      })
      const { service } = buildService([
        { url: LOTE_URL, signerCertificates: [operator.base64] },
        { url: SECOND_LOTE_URL, signerCertificates: [otherOperator.base64] },
      ])

      const ingestion = await service.ingestLote()

      expect(ingestion.lists.map((list) => list.location)).toEqual([LOTE_URL])
      expect(ingestion.failed).toEqual([
        { location: SECOND_LOTE_URL, reason: expect.stringMatching(/not signed with a certificate pinned for it/) },
      ])
    })

    test('refuses a list whose pinned signer certificate has expired', async () => {
      const expired = await createTestCertificate('Expired Scheme Operator', {
        notBefore: new Date(Date.now() - 30 * DAY_MS),
        notAfter: new Date(Date.now() - DAY_MS),
      })
      const document = pidProvidersList([[{ type: PID_ISSUANCE, certificates: [pid] }]])
      stubFetch({ [LOTE_URL]: sign(document, expired, es256Header(expired)) })
      const { service } = buildService([{ signerCertificates: [expired.base64] }])

      const ingestion = await service.ingestLote()

      expect(ingestion.lists).toEqual([])
      expect(reasonsOf(ingestion)).toEqual([
        expect.stringMatching(/certificate that signed the list .* is not valid now/),
      ])
    })

    test('refuses a list whose pinned signer certificate is not valid yet', async () => {
      const early = await createTestCertificate('Future Scheme Operator', {
        notBefore: new Date(Date.now() + DAY_MS),
        notAfter: new Date(Date.now() + 30 * DAY_MS),
      })
      const document = pidProvidersList([[{ type: PID_ISSUANCE, certificates: [pid] }]])
      stubFetch({ [LOTE_URL]: sign(document, early, es256Header(early)) })
      const { service } = buildService([{ signerCertificates: [early.base64] }])

      expect(reasonsOf(await service.ingestLote())).toEqual([expect.stringMatching(/is not valid now/)])
    })

    test('refuses an algorithm outside the allowed set before any key is used', async () => {
      const document = pidProvidersList([[{ type: PID_ISSUANCE, certificates: [pid] }]])
      const [header, payload, signature] = sign(document, operator, es256Header(operator)).split('.')
      const decoded = JSON.parse(Buffer.from(header, 'base64url').toString()) as Record<string, unknown>
      stubFetch({ [LOTE_URL]: `${base64url({ ...decoded, alg: 'ES256K' })}.${payload}.${signature}` })
      const { service } = buildService([{ signerCertificates: [operator.base64] }])

      const ingestion = await service.ingestLote()

      expect(ingestion.lists).toEqual([])
      expect(reasonsOf(ingestion)).toEqual([expect.stringMatching(/ES256K/)])
    })

    test('refuses a list whose algorithm does not fit the key of the pinned certificate', async () => {
      const document = pidProvidersList([[{ type: PID_ISSUANCE, certificates: [pid] }]])
      // Signed with the RSA key, but the header names the pinned P-256 certificate
      stubFetch({ [LOTE_URL]: sign(document, rsaOperator, { ...rs512Header(operator), 'x5t#o': undefined }) })
      const { service } = buildService([{ signerCertificates: [operator.base64] }])

      expect(reasonsOf(await service.ingestLote())).toEqual([expect.stringMatching(/can't verify a RS512 signature/)])
    })

    test('refuses a list whose payload was changed after signing', async () => {
      const document = pidProvidersList([[{ type: PID_ISSUANCE, certificates: [pid] }]])
      const [header, , signature] = sign(document, operator, es256Header(operator)).split('.')
      const forged = pidProvidersList([[{ type: PID_ISSUANCE, certificates: [other] }]])
      stubFetch({ [LOTE_URL]: `${header}.${base64url(forged)}.${signature}` })
      const { service } = buildService([{ signerCertificates: [operator.base64] }])

      const ingestion = await service.ingestLote()

      expect(ingestion.lists).toEqual([])
      expect(reasonsOf(ingestion)).toEqual([
        expect.stringMatching(/does not verify with the key of the pinned certificate/),
      ])
    })

    test('refuses a body that is not a compact JWS', async () => {
      stubFetch({ [LOTE_URL]: JSON.stringify(pidProvidersList([[{ type: PID_ISSUANCE, certificates: [pid] }]])) })
      const { service } = buildService([{ signerCertificates: [operator.base64] }])

      const ingestion = await service.ingestLote()

      expect(ingestion.lists).toEqual([])
      expect(ingestion.failed).toHaveLength(1)
    })
  })

  describe("Heka's own lists", () => {
    let agent: Agent
    let list: string
    let listSigner: string
    let iaca: string

    beforeAll(async () => {
      agent = await startInMemoryAgent({
        trustListSchemeOperator: 'Heka',
        trustListPartnerCertificates: [other],
        trustListPointers: [],
      })
      iaca = (await createTestCertificate('Tenant IACA')).base64
      await agent.genericRecords.save({
        content: {
          tenantContextId: 'tenant-a',
          certificateBase64: iaca,
          authorityName: 'Tenant A',
          docType: 'a',
          country: 'DE',
        },
        tags: { recordType: IACA_REGISTRY_RECORD_TYPE },
      })
      const x509SignerService = new X509SignerService(agent)
      const managedCertificates = new ManagedCertificateService(x509SignerService, createMock<Logger>())
      const schemeLists = new SchemeTrustListService(
        agent,
        managedCertificates,
        x509SignerService,
        createMock<Logger>(),
      )
      list = await schemeLists.getList('eaa-providers')
      const header = JSON.parse(Buffer.from(list.split('.')[0], 'base64url').toString()) as { x5c: string[] }
      listSigner = header.x5c[0]
    })

    afterAll(() => agent.shutdown())

    test('are accepted at `schema` level, with their entries as `eaa` entities', async () => {
      stubFetch({ [LOTE_URL]: list })
      const { service } = buildService([{ signerCertificates: [listSigner], validation: 'schema' }])

      const ingestion = await service.ingestLote()

      expect(ingestion.failed).toEqual([])
      expect(ingestion.lists[0].entities).toEqual([
        { category: 'eaa', issuance: [iaca] },
        { category: 'eaa', issuance: [other] },
      ])
    })

    test('are refused at `profile` level: they are no EU list', async () => {
      stubFetch({ [LOTE_URL]: list })
      const { service } = buildService([{ signerCertificates: [listSigner], validation: 'profile' }])

      const ingestion = await service.ingestLote()

      expect(ingestion.lists).toEqual([])
      expect(reasonsOf(ingestion)).toEqual([expect.stringMatching(/not a valid EU PID Providers List or EU Pub-EAA/)])
    })
  })

  describe('validation', () => {
    test('a list that misses the profile is refused at `profile` and accepted at `schema`', async () => {
      // What the German PID list does: the community rules in two languages
      const document = pidProvidersList([[{ type: PID_ISSUANCE, certificates: [pid] }]], {
        SchemeTypeCommunityRules: ['en', 'de'].map((lang) => ({
          lang,
          uriValue: 'http://uri.etsi.org/19602/PIDProviders/schemerules/EU',
        })),
      })

      const atProfile = await ingestOne(document)
      expect(atProfile.ingestion.lists).toEqual([])
      expect(reasonsOf(atProfile.ingestion)).toEqual([expect.stringMatching(/SchemeTypeCommunityRules/)])

      const atSchema = await ingestOne(document, { validation: 'schema' })
      expect(atSchema.ingestion.failed).toEqual([])
      expect(atSchema.ingestion.lists[0].entities).toEqual([{ category: 'pid', issuance: [pid] }])
    })

    test('a payload that is no LoTE is refused at both levels, although its signature verifies', async () => {
      for (const validation of ['profile', 'schema'] as const) {
        const { ingestion } = await ingestOne({ not: 'a lote' } as unknown as Document, { validation })
        expect(ingestion.lists).toEqual([])
        expect(ingestion.failed).toHaveLength(1)
      }
    })

    test('`territories` names the territories a profile list may declare; without it only `EU` passes', async () => {
      const german = pidProvidersList([[{ type: PID_ISSUANCE, certificates: [pid] }]], { SchemeTerritory: 'DE' })

      const byDefault = await ingestOne(german)
      expect(reasonsOf(byDefault.ingestion)).toEqual([expect.stringMatching(/SchemeTerritory must be EU/)])

      const allowed = await ingestOne(german, { territories: ['DE'] })
      expect(allowed.ingestion.lists).toHaveLength(1)

      const european = pidProvidersList([[{ type: PID_ISSUANCE, certificates: [pid] }]])
      const narrowed = await ingestOne(european, { territories: ['DE'] })
      expect(reasonsOf(narrowed.ingestion)).toEqual([expect.stringMatching(/SchemeTerritory must be DE/)])
    })
  })

  describe('which services become anchors', () => {
    test('the certificates of `PID/Revocation` services arrive as `status` of their entity', async () => {
      const { ingestion } = await ingestOne(
        pidProvidersList([
          [
            { type: PID_ISSUANCE, certificates: [pid] },
            { type: PID_REVOCATION, certificates: [pidStatus] },
          ],
          [{ type: PID_ISSUANCE, certificates: [other] }],
        ]),
      )

      expect(ingestion.lists[0].entities).toEqual([
        { category: 'pid', issuance: [pid], status: [pidStatus] },
        { category: 'pid', issuance: [other] },
      ])
    })

    test('an entity with revocation services only gives no entry', async () => {
      const { ingestion } = await ingestOne(pidProvidersList([[{ type: PID_REVOCATION, certificates: [pidStatus] }]]))

      expect(ingestion.failed).toEqual([])
      expect(ingestion.lists[0].entities).toEqual([])
    })

    test('a withdrawn Pub-EAA service is left out, and an entity with nothing else with it', async () => {
      const { ingestion } = await ingestOne(
        pubEaaProvidersList([
          [
            { type: PUB_EAA_ISSUANCE, certificates: [pubEaa] },
            { type: PUB_EAA_ISSUANCE, certificates: [other], status: PUB_EAA_WITHDRAWN },
            { type: PUB_EAA_REVOCATION, certificates: [pidStatus] },
          ],
          [{ type: PUB_EAA_ISSUANCE, certificates: [pid], status: PUB_EAA_WITHDRAWN }],
        ]),
      )

      expect(ingestion.failed).toEqual([])
      expect(ingestion.lists[0].entities).toEqual([{ category: 'pubEaa', issuance: [pubEaa], status: [pidStatus] }])
    })

    test.each([
      ['a wallet providers list', 'http://uri.etsi.org/19602/LoTEType/EUWalletProvidersList', WALLET_SOLUTION_ISSUANCE],
      [
        'an access certificate providers list',
        'http://uri.etsi.org/19602/LoTEType/EUWRPACProvidersList',
        WRPAC_ISSUANCE,
      ],
    ])('%s gives no anchors at either level', async (_name, loteType, serviceType) => {
      const document = otherList(loteType, [[{ type: serviceType, certificates: [other] }]])

      const atProfile = await ingestOne(document)
      expect(atProfile.ingestion.lists).toEqual([])
      expect(atProfile.ingestion.failed).toHaveLength(1)

      const atSchema = await ingestOne(document, { validation: 'schema' })
      expect(atSchema.ingestion.failed).toEqual([])
      expect(atSchema.ingestion.lists[0].entities).toEqual([])
    })

    test('at `schema` level only the fixed service types count, and only with an active status', async () => {
      const { ingestion } = await ingestOne(
        otherList('https://scheme.example/lote/type/providers', [
          [
            {
              type: TL_EAA,
              certificates: [pubEaa],
              status: 'http://uri.etsi.org/TrstSvc/TrustedList/Svcstatus/granted',
            },
            {
              type: TL_EAA,
              certificates: [pidStatus],
              status: 'http://uri.etsi.org/TrstSvc/TrustedList/Svcstatus/withdrawn',
            },
            // Not a service type of TS 119 602, whatever a profile of the package says
            { type: EAA_ISSUANCE, certificates: [other] },
            { type: WRPAC_ISSUANCE, certificates: [other] },
            { type: 'http://uri.etsi.org/TrstSvc/Svctype/CA/QC', certificates: [other] },
          ],
          // One entity with services of two categories gives one entry for each
          [
            { type: PID_ISSUANCE, certificates: [pid] },
            { type: PUB_EAA_ISSUANCE, certificates: [other], status: PUB_EAA_NOTIFIED },
          ],
        ]),
        { validation: 'schema' },
      )

      expect(ingestion.failed).toEqual([])
      expect(ingestion.lists[0].entities).toEqual([
        { category: 'eaa', issuance: [pubEaa] },
        { category: 'pid', issuance: [pid] },
        { category: 'pubEaa', issuance: [other] },
      ])
    })

    test('a certificate that cannot be parsed is dropped alone and logged', async () => {
      const garbage = Buffer.from('not a certificate').toString('base64')
      const { ingestion, logger } = await ingestOne(
        pidProvidersList([
          [
            { type: PID_ISSUANCE, certificates: [garbage, pid, pid] },
            { type: PID_REVOCATION, certificates: [garbage] },
          ],
          [{ type: PID_ISSUANCE, certificates: [garbage] }],
          [{ type: PID_ISSUANCE, certificates: [other] }],
        ]),
      )

      expect(ingestion.failed).toEqual([])
      expect(ingestion.lists[0].entities).toEqual([
        // The entity named a revocation certificate, so its status lists are not left to the issuer's own chain
        { category: 'pid', issuance: [pid], status: [] },
        { category: 'pid', issuance: [other] },
      ])
      expect(logger.warn).toHaveBeenCalledWith(
        { dropped: expect.any(Array) },
        expect.stringMatching(/3 certificate\(s\) could not be parsed/),
      )
    })
  })

  describe('fetching, freshness and replay', () => {
    test('an unreachable, oversized or timed-out list fails alone, with its reason', async () => {
      const third = 'https://ec.example/lote/third.json'
      const document = pidProvidersList([[{ type: PID_ISSUANCE, certificates: [pid] }]])
      const jws = sign(document, operator, es256Header(operator))
      stubFetch({
        [LOTE_URL]: jws,
        [SECOND_LOTE_URL]: textResponse(jws, { 'content-length': String(6 * 1024 * 1024) }),
        [third]: () => Promise.reject(Object.assign(new Error('The operation was aborted'), { name: 'TimeoutError' })),
        // The fourth URL is not routed: HTTP 404
      })
      const { service, logger } = buildService(
        [LOTE_URL, SECOND_LOTE_URL, third, 'https://ec.example/lote/fourth.json'].map((url) => ({
          url,
          signerCertificates: [operator.base64],
        })),
      )

      const ingestion = await service.ingestLote()

      expect(ingestion.lists.map((list) => list.location)).toEqual([LOTE_URL])
      expect(ingestion.failed).toEqual([
        { location: SECOND_LOTE_URL, reason: expect.stringMatching(/too large: 6291456 bytes declared/) },
        { location: third, reason: expect.stringMatching(/timed out after 15000 ms/) },
        { location: 'https://ec.example/lote/fourth.json', reason: expect.stringMatching(/HTTP 404/) },
      ])
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ failed: ingestion.failed }),
        expect.stringMatching(/3 of 4 list\(s\) were not accepted/),
      )
    })

    test('a list past its NextUpdate is refused although its signature verifies; the grace is five minutes', async () => {
      const withNextUpdate = (msAgo: number) =>
        pidProvidersList([[{ type: PID_ISSUANCE, certificates: [pid] }]], {
          ListIssueDateTime: new Date(Date.now() - 30 * DAY_MS).toISOString(),
          NextUpdate: new Date(Date.now() - msAgo).toISOString(),
        })

      const stale = await ingestOne(withNextUpdate(60 * 60 * 1000))
      expect(stale.ingestion.lists).toEqual([])
      expect(reasonsOf(stale.ingestion)).toEqual([expect.stringMatching(/is stale: its NextUpdate .* has passed/)])

      const withinGrace = await ingestOne(withNextUpdate(2 * 60 * 1000))
      expect(withinGrace.ingestion.lists).toHaveLength(1)
    })

    test('a list with a lower sequence number than the last accepted one for its location is refused', async () => {
      const { service } = buildService([{ signerCertificates: [operator.base64] }])
      const ingest = (LoTESequenceNumber: number) => {
        const document = pidProvidersList([[{ type: PID_ISSUANCE, certificates: [pid] }]], { LoTESequenceNumber })
        stubFetch({ [LOTE_URL]: sign(document, operator, es256Header(operator)) })
        return service.ingestLote()
      }

      expect((await ingest(5)).lists).toHaveLength(1)
      const replayed = await ingest(4)
      expect(replayed.lists).toEqual([])
      expect(reasonsOf(replayed)).toEqual([expect.stringMatching(/went back: got 4, last accepted 5/)])
      expect((await ingest(5)).lists).toHaveLength(1)
      expect((await ingest(6)).lists).toHaveLength(1)
    })

    test('a list that fails a later check does not move the sequence number on', async () => {
      const { service } = buildService([{ signerCertificates: [operator.base64] }])
      const ingest = (LoTESequenceNumber: number, signer: TestCertificate) => {
        const document = pidProvidersList([[{ type: PID_ISSUANCE, certificates: [pid] }]], { LoTESequenceNumber })
        stubFetch({ [LOTE_URL]: sign(document, signer, es256Header(signer)) })
        return service.ingestLote()
      }

      expect((await ingest(5, operator)).lists).toHaveLength(1)
      // An unpinned signer claims a far higher number
      expect((await ingest(900, otherOperator)).lists).toEqual([])
      expect((await ingest(6, operator)).lists).toHaveLength(1)
    })
  })
})
