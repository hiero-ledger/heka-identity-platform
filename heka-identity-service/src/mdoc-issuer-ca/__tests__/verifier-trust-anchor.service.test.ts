import type { EuListIngestion, EuTrustedEntity } from '../eu-trust-anchor-ingestion.service'
import type { VerificationTrustContext } from '../verifier-trust-anchor.service'
import type { AgentContext } from '@credo-ts/core'

import { ClaimFormat, Mdoc } from '@credo-ts/core'
import { createMock } from '@golevelup/ts-vitest'

import { Agent } from 'common/agent'
import { Logger } from 'common/logger'
import { X509SignerService } from 'x509-signing'

import { createTestCertificate } from '../../__tests__/test-certificates'
import { EuTrustAnchorIngestionService, LIST_NEXT_UPDATE_GRACE_MS } from '../eu-trust-anchor-ingestion.service'
import {
  TRUST_REFRESH_RETRY_MS,
  VerifierTrustAnchorService,
  VerifierTrustSource,
} from '../verifier-trust-anchor.service'

const IACA_A = 'IACA-A'
const IACA_B = 'IACA-B'
const SERVICE_ROOT = 'SERVICE-ROOT'

const PID_DOCTYPE = 'eu.europa.ec.eudi.pid.1'
const PID_VCT = 'urn:eudi:pid:1'
const MDL_DOCTYPE = 'org.iso.18013.5.1.mDL'
const DIPLOMA_VCT = 'https://issuer.example/diploma'

const LOTL_DE = 'https://de.example/tl.xml'
const LOTL_FR = 'https://fr.example/tl.xml'
const LOTE_PID = 'https://ec.example/pid-providers'
const LOTE_PUB_EAA = 'https://ec.example/pub-eaa-providers'

const HOUR_MS = 60 * 60 * 1000

type Verification = VerificationTrustContext['verification']
type Credential = Extract<Verification, { type: 'credential' }>['credential']

const x509Signer: VerificationTrustContext['signer'] = { method: 'x509', certificateChain: [] }
const didSigner: VerificationTrustContext['signer'] = { method: 'did', didUrl: 'did:key:z6Mk#z6Mk' }

/** A stand-in mdoc: the service asks only what it is and for its doctype. */
const mdoc = (docType: string): Credential =>
  Object.create(Mdoc.prototype, { docType: { value: docType } }) as Credential
const sdJwtVc = (vct: string): Credential =>
  ({ claimFormat: ClaimFormat.SdJwtDc, payload: { vct } }) as unknown as Credential
const w3cJwtVc = (): Credential => ({ claimFormat: ClaimFormat.JwtVc }) as unknown as Credential

const credentialContext = (credential: Credential, signer = x509Signer): VerificationTrustContext => ({
  signer,
  verification: { type: 'credential', credential },
})

const issuer = (issuance: string[], status?: string[]) => ({ method: 'x509', issuance, ...(status ? { status } : {}) })
const list = (location: string, entities: EuTrustedEntity[], nextUpdate?: Date) => ({ location, nextUpdate, entities })

/** A promise that the test settles by hand. */
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

describe('VerifierTrustAnchorService: whom the service trusts as a relying party', () => {
  const agentContext = {} as AgentContext
  let partnerA: string
  let partnerB: string

  beforeAll(async () => {
    ;[partnerA, partnerB] = (
      await Promise.all(['Partner A', 'Partner B'].map((name) => createTestCertificate(name)))
    ).map((certificate) => certificate.base64)
  })

  afterEach(() => vi.useRealTimers())

  const build = (
    sources: VerifierTrustSource[],
    options: {
      serviceRoot?: string | null
      registry?: string[]
      partnerCertificates?: string
      pidTypes?: string[]
      lotl?: EuListIngestion
      lote?: EuListIngestion
      refreshSeconds?: number
    } = {},
  ) => {
    const agent = createMock<Agent>({
      agencyConfig: {
        verifierTrustSources: sources,
        verifierTrustRefreshSeconds: options.refreshSeconds ?? 86400,
        trustListPartnerCertificates: options.partnerCertificates ?? partnerA,
        euPidCredentialTypes: options.pidTypes ?? [PID_DOCTYPE, PID_VCT],
      },
      genericRecords: {
        findAllByQuery: vi
          .fn()
          .mockResolvedValue(
            (options.registry ?? [IACA_A, IACA_B]).map((certificateBase64) => ({ content: { certificateBase64 } })),
          ),
      },
    } as unknown as Partial<Agent>)

    const x509SignerService: X509SignerService = createMock<X509SignerService>()
    vi.mocked(x509SignerService.getServiceRootCertificate).mockResolvedValue(
      options.serviceRoot === null
        ? null
        : { certificateBase64: options.serviceRoot ?? SERVICE_ROOT, fingerprint: 'fingerprint' },
    )

    const ingestion: EuTrustAnchorIngestionService = createMock<EuTrustAnchorIngestionService>()
    vi.mocked(ingestion.ingestLotl).mockResolvedValue(
      options.lotl ?? { lists: [list(LOTL_DE, [{ category: 'qeaa', issuance: ['QEAA-DE'] }])], failed: [] },
    )
    vi.mocked(ingestion.ingestLote).mockResolvedValue(
      options.lote ?? {
        lists: [
          list(LOTE_PID, [{ category: 'pid', issuance: ['PID-A'], status: ['PID-A-STATUS'] }]),
          list(LOTE_PUB_EAA, [{ category: 'pubEaa', issuance: ['PUB-EAA-A'] }]),
        ],
        failed: [],
      },
    )

    const logger: Logger = createMock<Logger>()
    const service = new VerifierTrustAnchorService(agent, x509SignerService, ingestion, logger)
    const trustedFor = async (credential: Credential) =>
      (await service.getTrustedIssuersForVerification(agentContext, credentialContext(credential)))?.trustedIssuers
    return { service, ingestion, x509SignerService, agent, logger, trustedFor }
  }

  describe('what Credo is left to decide itself', () => {
    test('a credential signed with a DID', async () => {
      const { service, ingestion } = build(['registry', 'config', 'lotl', 'lote'])

      for (const type of ['credential', 'openId4VpCredential'] as const) {
        const context = { signer: didSigner, verification: { type, credential: sdJwtVc(DIPLOMA_VCT) } }
        await expect(
          service.getTrustedIssuersForVerification(agentContext, context as VerificationTrustContext),
        ).resolves.toBeUndefined()
      }
      // And nothing is loaded for it
      expect(ingestion.ingestLotl).not.toHaveBeenCalled()
    })

    test.each([
      ['a signed authorization request', { type: 'oauth2SecuredAuthorizationRequest', authorizationRequest: {} }],
      ['a key attestation', { type: 'openId4VciKeyAttestation', keyAttestation: {} }],
      ['a client attestation', { type: 'oauth2ClientAttestation', clientAttestation: {} }],
      ['signed issuer metadata', { type: 'openId4VciCredentialIssuerMetadata', credentialIssuerMetadata: {} }],
      ['mdoc reader authentication', { type: 'mdocReaderAuth', docType: MDL_DOCTYPE, nameSpaces: {} }],
    ])('%s, also when it is signed under an X.509 chain', async (_name, verification) => {
      const { service } = build(['registry', 'config', 'lotl', 'lote'])
      const context = { signer: x509Signer, verification } as unknown as VerificationTrustContext

      await expect(service.getTrustedIssuersForVerification(agentContext, context)).resolves.toBeUndefined()
    })
  })

  describe('an X.509-signed credential', () => {
    test('gets the same answer when Credo asks for it as part of an OpenID4VP presentation', async () => {
      const { service, trustedFor } = build(['registry', 'config'])

      for (const credential of [mdoc(MDL_DOCTYPE), sdJwtVc(DIPLOMA_VCT)]) {
        const presented = await service.getTrustedIssuersForVerification(agentContext, {
          signer: x509Signer,
          verification: { type: 'openId4VpCredential', credential },
        } as VerificationTrustContext)

        expect(presented?.trustedIssuers.length).toBeGreaterThan(0)
        expect(presented?.trustedIssuers).toEqual(await trustedFor(credential))
      }
    })

    test('with no issuer from any source gets an empty list, which Credo rejects, and never `undefined`', async () => {
      const empty = build(['registry', 'config'], { registry: [], serviceRoot: null, partnerCertificates: '' })
      expect(await empty.trustedFor(mdoc(MDL_DOCTYPE))).toEqual([])
      expect(await empty.trustedFor(sdJwtVc(DIPLOMA_VCT))).toEqual([])

      const noSources = build([])
      expect(await noSources.trustedFor(mdoc(MDL_DOCTYPE))).toEqual([])
    })
  })

  describe('registry', () => {
    test('an mdoc is trusted under the tenant IACAs, one entry each, and never under the service root', async () => {
      const { trustedFor, x509SignerService } = build(['registry'], { registry: [IACA_A, IACA_B, IACA_A] })

      expect(await trustedFor(mdoc(MDL_DOCTYPE))).toEqual([issuer([IACA_A]), issuer([IACA_B])])
      expect(await trustedFor(mdoc(PID_DOCTYPE))).toEqual([issuer([IACA_A]), issuer([IACA_B])])
      expect(x509SignerService.getServiceRootCertificate).not.toHaveBeenCalled()
    })

    test('any other credential is trusted under the service root, and never under an IACA', async () => {
      const { trustedFor, agent } = build(['registry'])

      for (const credential of [sdJwtVc(DIPLOMA_VCT), sdJwtVc(PID_VCT), w3cJwtVc()]) {
        expect(await trustedFor(credential)).toEqual([issuer([SERVICE_ROOT])])
      }
      expect(agent.genericRecords.findAllByQuery).not.toHaveBeenCalled()
    })

    test('before the service root exists, nothing but an mdoc has a registry issuer', async () => {
      const { trustedFor } = build(['registry'], { serviceRoot: null })

      expect(await trustedFor(sdJwtVc(DIPLOMA_VCT))).toEqual([])
    })
  })

  describe('config', () => {
    test('each partner certificate is an entry for every credential type', async () => {
      const { trustedFor } = build(['config'], { partnerCertificates: `${partnerA},${partnerB},${partnerA}` })

      for (const credential of [mdoc(MDL_DOCTYPE), mdoc(PID_DOCTYPE), sdJwtVc(DIPLOMA_VCT), sdJwtVc(PID_VCT)]) {
        expect(await trustedFor(credential)).toEqual([issuer([partnerA]), issuer([partnerB])])
      }
    })

    test('a value that is not a certificate fails when the service is created, naming the variable', () => {
      expect(() => build(['config'], { partnerCertificates: 'bm90IGEgY2VydGlmaWNhdGU=' })).toThrow(
        /TRUST_LIST_PARTNER_CERTIFICATES/,
      )
      // The value is not read when the source is off
      expect(() => build(['registry'], { partnerCertificates: 'bm90IGEgY2VydGlmaWNhdGU=' })).not.toThrow()
    })
  })

  describe('the EU lists', () => {
    const lotl: EuListIngestion = {
      lists: [list(LOTL_DE, [{ category: 'qeaa', issuance: ['QEAA-DE-1', 'QEAA-DE-2'] }])],
      failed: [],
    }
    const lote: EuListIngestion = {
      lists: [
        list(LOTE_PID, [
          { category: 'pid', issuance: ['PID-A'], status: ['PID-A-STATUS'] },
          { category: 'pid', issuance: ['PID-B'] },
        ]),
        list(LOTE_PUB_EAA, [
          { category: 'pubEaa', issuance: ['PUB-EAA-A'], status: ['PUB-EAA-A-STATUS-1', 'PUB-EAA-A-STATUS-2'] },
          { category: 'eaa', issuance: ['EAA-A'] },
        ]),
      ],
      failed: [],
    }
    const pidIssuers = [issuer(['PID-A'], ['PID-A-STATUS']), issuer(['PID-B'])]
    const otherIssuers = [
      issuer(['QEAA-DE-1', 'QEAA-DE-2']),
      issuer(['PUB-EAA-A'], ['PUB-EAA-A-STATUS-1', 'PUB-EAA-A-STATUS-2']),
      issuer(['EAA-A']),
    ]

    test('a PID type is trusted under the PID providers only, one entry per entity with its status certificates', async () => {
      const { trustedFor } = build(['lotl', 'lote'], { lotl, lote })

      expect(await trustedFor(mdoc(PID_DOCTYPE))).toEqual(pidIssuers)
      expect(await trustedFor(sdJwtVc(PID_VCT))).toEqual(pidIssuers)
    })

    test('every other type is trusted under the providers of every other category, and under no PID provider', async () => {
      const { trustedFor } = build(['lotl', 'lote'], { lotl, lote })

      expect(await trustedFor(mdoc(MDL_DOCTYPE))).toEqual(otherIssuers)
      expect(await trustedFor(sdJwtVc(DIPLOMA_VCT))).toEqual(otherIssuers)
      // A credential without a doctype or a vct is not a PID
      expect(await trustedFor(w3cJwtVc())).toEqual(otherIssuers)
    })

    test('the PID types are those of EU_PID_CREDENTIAL_TYPES, matched exactly', async () => {
      const { trustedFor } = build(['lote'], { lote, pidTypes: ['urn:example:pid'] })

      expect(await trustedFor(sdJwtVc('urn:example:pid'))).toEqual(pidIssuers)
      expect(await trustedFor(mdoc('urn:example:pid'))).toEqual(pidIssuers)
      for (const credential of [sdJwtVc(PID_VCT), sdJwtVc('urn:example:pid:1'), sdJwtVc('URN:EXAMPLE:PID')]) {
        expect(await trustedFor(credential)).toEqual([otherIssuers[1], otherIssuers[2]])
      }
    })
  })

  describe('VERIFIER_TRUST_SOURCES', () => {
    test('each source contributes only when it is named, and none is read otherwise', async () => {
      const registryOnly = build(['registry'])
      expect(await registryOnly.trustedFor(mdoc(MDL_DOCTYPE))).toEqual([issuer([IACA_A]), issuer([IACA_B])])
      expect(registryOnly.ingestion.ingestLotl).not.toHaveBeenCalled()
      expect(registryOnly.ingestion.ingestLote).not.toHaveBeenCalled()

      const configOnly = build(['config'])
      expect(await configOnly.trustedFor(mdoc(MDL_DOCTYPE))).toEqual([issuer([partnerA])])
      expect(configOnly.agent.genericRecords.findAllByQuery).not.toHaveBeenCalled()

      const lotlOnly = build(['lotl'])
      expect(await lotlOnly.trustedFor(mdoc(MDL_DOCTYPE))).toEqual([issuer(['QEAA-DE'])])
      expect(lotlOnly.ingestion.ingestLote).not.toHaveBeenCalled()

      const loteOnly = build(['lote'])
      expect(await loteOnly.trustedFor(mdoc(MDL_DOCTYPE))).toEqual([issuer(['PUB-EAA-A'])])
      expect(loteOnly.ingestion.ingestLotl).not.toHaveBeenCalled()
    })

    test('all sources are united in one fixed order, whatever order the variable has', async () => {
      const { trustedFor } = build(['lote', 'config', 'lotl', 'registry', 'config'])

      expect(await trustedFor(mdoc(MDL_DOCTYPE))).toEqual([
        issuer([IACA_A]),
        issuer([IACA_B]),
        issuer([partnerA]),
        issuer(['QEAA-DE']),
        issuer(['PUB-EAA-A']),
      ])
      expect(await trustedFor(sdJwtVc(PID_VCT))).toEqual([
        issuer([SERVICE_ROOT]),
        issuer([partnerA]),
        issuer(['PID-A'], ['PID-A-STATUS']),
      ])
    })
  })

  describe('freshness of the EU lists', () => {
    const qeaa = (certificate: string): EuTrustedEntity => ({ category: 'qeaa', issuance: [certificate] })

    test('a refresh replaces the lists that loaded, and a list that failed keeps its last accepted copy', async () => {
      const { service, ingestion, trustedFor, logger } = build(['lotl'], {
        lotl: { lists: [list(LOTL_DE, [qeaa('DE-1')]), list(LOTL_FR, [qeaa('FR-1')])], failed: [] },
      })
      expect(await trustedFor(mdoc(MDL_DOCTYPE))).toEqual([issuer(['DE-1']), issuer(['FR-1'])])

      vi.mocked(ingestion.ingestLotl).mockResolvedValue({
        lists: [list(LOTL_DE, [qeaa('DE-2')])],
        failed: [{ location: LOTL_FR, territory: 'FR', reason: 'offline' }],
      })
      await service.refresh()

      expect(await trustedFor(mdoc(MDL_DOCTYPE))).toEqual([issuer(['DE-2']), issuer(['FR-1'])])
      expect(logger.warn).toHaveBeenCalledWith(
        { source: 'lotl', kept: [LOTL_FR] },
        expect.stringMatching(/stay in use/),
      )
    })

    test('a list that failed and was never accepted contributes nothing', async () => {
      const { trustedFor } = build(['lotl'], {
        lotl: { lists: [], failed: [{ location: LOTL_FR, territory: 'FR', reason: 'offline' }] },
      })

      expect(await trustedFor(mdoc(MDL_DOCTYPE))).toEqual([])
    })

    test('a national list the list of lists no longer points to is dropped', async () => {
      const { service, ingestion, trustedFor } = build(['lotl'], {
        lotl: { lists: [list(LOTL_DE, [qeaa('DE-1')]), list(LOTL_FR, [qeaa('FR-1')])], failed: [] },
      })
      await trustedFor(mdoc(MDL_DOCTYPE))

      vi.mocked(ingestion.ingestLotl).mockResolvedValue({ lists: [list(LOTL_DE, [qeaa('DE-1')])], failed: [] })
      await service.refresh()

      expect(await trustedFor(mdoc(MDL_DOCTYPE))).toEqual([issuer(['DE-1'])])
    })

    test('when the list of lists itself fails, every national copy stays, each until its own NextUpdate', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      const start = Date.now()
      const { service, ingestion, trustedFor, logger } = build(['lotl'], {
        lotl: {
          lists: [
            list(LOTL_DE, [qeaa('DE-1')], new Date(start + 2 * HOUR_MS)),
            list(LOTL_FR, [qeaa('FR-1')], new Date(start + 4 * HOUR_MS)),
            // A closed list declares no NextUpdate
            list('https://closed.example/tl.xml', [qeaa('CLOSED-1')]),
          ],
          failed: [],
        },
      })
      await trustedFor(mdoc(MDL_DOCTYPE))

      vi.mocked(ingestion.ingestLotl).mockRejectedValue(new Error('the EU List of Trusted Lists was not accepted'))
      await service.refresh()
      expect(await trustedFor(mdoc(MDL_DOCTYPE))).toEqual([issuer(['DE-1']), issuer(['FR-1']), issuer(['CLOSED-1'])])
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'lotl', kept: 3 }),
        expect.stringMatching(/could not be refreshed/),
      )

      // Within the grace after the German NextUpdate the copy still counts
      vi.setSystemTime(start + 2 * HOUR_MS + LIST_NEXT_UPDATE_GRACE_MS - 1000)
      expect(await trustedFor(mdoc(MDL_DOCTYPE))).toHaveLength(3)

      vi.mocked(logger.warn).mockClear()
      vi.setSystemTime(start + 2 * HOUR_MS + LIST_NEXT_UPDATE_GRACE_MS + 1000)
      expect(await trustedFor(mdoc(MDL_DOCTYPE))).toEqual([issuer(['FR-1']), issuer(['CLOSED-1'])])
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'lotl', location: LOTL_DE }),
        expect.stringMatching(/past its NextUpdate and contributes no issuer/),
      )
      // Said once, not in every verification
      await trustedFor(mdoc(MDL_DOCTYPE))
      expect(logger.warn).toHaveBeenCalledTimes(1)

      vi.setSystemTime(start + 5 * HOUR_MS)
      expect(await trustedFor(mdoc(MDL_DOCTYPE))).toEqual([issuer(['CLOSED-1'])])
    })

    test('the kept copy of a failed list ends at its NextUpdate too, and a later load brings the list back', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      const start = Date.now()
      const pid: EuTrustedEntity = { category: 'pid', issuance: ['PID-A'] }
      const { service, ingestion, trustedFor } = build(['lote'], {
        lote: { lists: [list(LOTE_PID, [pid], new Date(start + HOUR_MS))], failed: [] },
      })
      await trustedFor(sdJwtVc(PID_VCT))

      vi.mocked(ingestion.ingestLote).mockResolvedValue({
        lists: [],
        failed: [{ location: LOTE_PID, reason: 'offline' }],
      })
      await service.refresh()
      expect(await trustedFor(sdJwtVc(PID_VCT))).toEqual([issuer(['PID-A'])])

      vi.setSystemTime(start + 2 * HOUR_MS)
      expect(await trustedFor(sdJwtVc(PID_VCT))).toEqual([])
      // The copy is gone, so the next failure has nothing to keep
      await service.refresh()
      expect(await trustedFor(sdJwtVc(PID_VCT))).toEqual([])

      vi.mocked(ingestion.ingestLote).mockResolvedValue({
        lists: [list(LOTE_PID, [pid], new Date(start + 48 * HOUR_MS))],
        failed: [],
      })
      await service.refresh()
      expect(await trustedFor(sdJwtVc(PID_VCT))).toEqual([issuer(['PID-A'])])
    })

    test('one source failing as a whole does not stop the other', async () => {
      const { ingestion, trustedFor } = build(['lotl', 'lote'])
      vi.mocked(ingestion.ingestLotl).mockRejectedValue(new Error('offline'))

      expect(await trustedFor(mdoc(MDL_DOCTYPE))).toEqual([issuer(['PUB-EAA-A'])])
    })
  })

  describe('when the EU lists are loaded', () => {
    test('a verification before the first load has finished waits for it; later ones never wait and never fetch', async () => {
      const { service, ingestion, trustedFor } = build(['lotl'])
      const firstLoad = deferred<EuListIngestion>()
      vi.mocked(ingestion.ingestLotl).mockReturnValue(firstLoad.promise)

      service.onModuleInit()
      let answered = false
      const early = trustedFor(mdoc(MDL_DOCTYPE)).then((issuers) => {
        answered = true
        return issuers
      })
      await new Promise((resolve) => setImmediate(resolve))
      expect(answered).toBe(false)

      firstLoad.resolve({ lists: [list(LOTL_DE, [{ category: 'qeaa', issuance: ['DE-1'] }])], failed: [] })
      expect(await early).toEqual([issuer(['DE-1'])])
      expect(ingestion.ingestLotl).toHaveBeenCalledTimes(1)

      // A refresh that never finishes: verifications go on with what is there
      vi.mocked(ingestion.ingestLotl).mockReturnValue(new Promise(() => undefined))
      void service.refresh()
      expect(await trustedFor(mdoc(MDL_DOCTYPE))).toEqual([issuer(['DE-1'])])
      expect(await trustedFor(mdoc(MDL_DOCTYPE))).toEqual([issuer(['DE-1'])])
      expect(ingestion.ingestLotl).toHaveBeenCalledTimes(2)
      service.onModuleDestroy()
    })

    test('a first load that fails does not block or fail the verifications', async () => {
      const { ingestion, trustedFor } = build(['registry', 'lotl'])
      vi.mocked(ingestion.ingestLotl).mockRejectedValue(new Error('offline'))

      expect(await trustedFor(mdoc(MDL_DOCTYPE))).toEqual([issuer([IACA_A]), issuer([IACA_B])])
      expect(await trustedFor(mdoc(MDL_DOCTYPE))).toEqual([issuer([IACA_A]), issuer([IACA_B])])
      // The next attempt is the timer's
      expect(ingestion.ingestLotl).toHaveBeenCalledTimes(1)
    })

    test('the lists are loaded at start and then every VERIFIER_TRUST_REFRESH_SECONDS', async () => {
      vi.useFakeTimers()
      const { service, ingestion } = build(['lotl', 'lote'], { refreshSeconds: 600 })

      service.onModuleInit()
      await vi.advanceTimersByTimeAsync(0)
      expect(ingestion.ingestLotl).toHaveBeenCalledTimes(1)
      expect(ingestion.ingestLote).toHaveBeenCalledTimes(1)

      await vi.advanceTimersByTimeAsync(599_000)
      expect(ingestion.ingestLotl).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(ingestion.ingestLotl).toHaveBeenCalledTimes(2)
      expect(ingestion.ingestLote).toHaveBeenCalledTimes(2)

      service.onModuleDestroy()
      await vi.advanceTimersByTimeAsync(1_200_000)
      expect(ingestion.ingestLotl).toHaveBeenCalledTimes(2)
    })

    test('a source that could load nothing is tried again sooner, and at the regular interval once it loads', async () => {
      vi.useFakeTimers()
      const { service, ingestion } = build(['lotl', 'lote'])
      // The list of lists is out of reach, as when the network is not up yet at start
      vi.mocked(ingestion.ingestLotl).mockRejectedValueOnce(new Error('offline'))

      service.onModuleInit()
      await vi.advanceTimersByTimeAsync(0)
      expect(ingestion.ingestLotl).toHaveBeenCalledTimes(1)

      await vi.advanceTimersByTimeAsync(TRUST_REFRESH_RETRY_MS - 1_000)
      expect(ingestion.ingestLotl).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(ingestion.ingestLotl).toHaveBeenCalledTimes(2)
      expect(ingestion.ingestLote).toHaveBeenCalledTimes(2)

      // That run loaded, so the next one is a day away
      await vi.advanceTimersByTimeAsync(86_400_000 - 1_000)
      expect(ingestion.ingestLotl).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(ingestion.ingestLotl).toHaveBeenCalledTimes(3)
      service.onModuleDestroy()
    })

    test('every list of a source failing counts as loading nothing; one list failing among others does not', async () => {
      vi.useFakeTimers()
      const everyListFailed = build(['lote'], {
        lote: { lists: [], failed: [{ location: LOTE_PID, reason: 'offline' }] },
      })
      everyListFailed.service.onModuleInit()
      await vi.advanceTimersByTimeAsync(TRUST_REFRESH_RETRY_MS)
      expect(everyListFailed.ingestion.ingestLote).toHaveBeenCalledTimes(2)
      everyListFailed.service.onModuleDestroy()

      const oneListFailed = build(['lote'], {
        lote: {
          lists: [list(LOTE_PID, [{ category: 'pid', issuance: ['PID-A'] }])],
          failed: [{ location: LOTE_PUB_EAA, reason: 'offline' }],
        },
      })
      oneListFailed.service.onModuleInit()
      await vi.advanceTimersByTimeAsync(TRUST_REFRESH_RETRY_MS)
      expect(oneListFailed.ingestion.ingestLote).toHaveBeenCalledTimes(1)
      oneListFailed.service.onModuleDestroy()
    })

    test('the earlier attempt never comes later than the regular interval', async () => {
      vi.useFakeTimers()
      const { service, ingestion } = build(['lotl'], { refreshSeconds: 600 })
      vi.mocked(ingestion.ingestLotl).mockRejectedValue(new Error('offline'))

      service.onModuleInit()
      await vi.advanceTimersByTimeAsync(600_000)
      expect(ingestion.ingestLotl).toHaveBeenCalledTimes(2)
      service.onModuleDestroy()
    })

    test('without an EU source nothing is scheduled', () => {
      vi.useFakeTimers()
      const { service } = build(['registry', 'config'])

      service.onModuleInit()

      expect(vi.getTimerCount()).toBe(0)
    })

    test('refreshes at the same time share one run, and the sources are read one after the other', async () => {
      const { service, ingestion } = build(['lotl', 'lote'])
      const lotlLoad = deferred<EuListIngestion>()
      vi.mocked(ingestion.ingestLotl).mockReturnValue(lotlLoad.promise)

      const runs = [service.refresh(), service.refresh(), service.refresh()]
      await new Promise((resolve) => setImmediate(resolve))
      expect(ingestion.ingestLotl).toHaveBeenCalledTimes(1)
      // The second source waits for the first: two XML lists are never in memory at once
      expect(ingestion.ingestLote).not.toHaveBeenCalled()

      lotlLoad.resolve({ lists: [], failed: [] })
      await Promise.all(runs)
      expect(ingestion.ingestLotl).toHaveBeenCalledTimes(1)
      expect(ingestion.ingestLote).toHaveBeenCalledTimes(1)

      await service.refresh()
      expect(ingestion.ingestLotl).toHaveBeenCalledTimes(2)
    })
  })
})
