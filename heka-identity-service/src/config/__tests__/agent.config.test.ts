import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import agentConfig from 'config/agent'
import { INSECURE_DEFAULTS } from 'config/insecure-defaults'

import { createTestCertificate, RSA_PSS_KEY_CERTIFICATE } from '../../__tests__/test-certificates'

describe('agent config: Indy-Besu endorser key', () => {
  let originalEnv: NodeJS.ProcessEnv

  beforeEach(() => {
    originalEnv = { ...process.env }
    process.env.DID_METHODS = 'key,indybesu'
    delete process.env.INDY_BESU_ENDORSER_PRIVATE_KEY
  })

  afterEach(() => {
    process.env = originalEnv
  })

  it('normalises the key: 0x, upper case and surrounding whitespace are accepted', () => {
    process.env.INDY_BESU_ENDORSER_PRIVATE_KEY = ` 0x${INSECURE_DEFAULTS.INDY_BESU_ENDORSER_PRIVATE_KEY.toUpperCase()}\n`

    expect(agentConfig().indyBesuEndorserPrivateKey).toBe(INSECURE_DEFAULTS.INDY_BESU_ENDORSER_PRIVATE_KEY)
  })

  it.each([
    ['too short', 'c87509a1c067bbde78beb793e6fa7653'],
    ['not hex', `${INSECURE_DEFAULTS.INDY_BESU_ENDORSER_PRIVATE_KEY.slice(0, 63)}z`],
    ['not a secp256k1 scalar', '0'.repeat(64)],
  ])('refuses a key that is %s, without the value in the message', (_label, value) => {
    process.env.INDY_BESU_ENDORSER_PRIVATE_KEY = value

    expect(() => agentConfig()).toThrow(
      'INDY_BESU_ENDORSER_PRIVATE_KEY is not a valid secp256k1 private key (64 hex characters)',
    )
    expect(() => agentConfig()).not.toThrow(value)
  })

  it('does not check the key when did:indybesu is not enabled', () => {
    process.env.DID_METHODS = 'key'
    process.env.INDY_BESU_ENDORSER_PRIVATE_KEY = 'not-a-key'

    expect(() => agentConfig()).not.toThrow()
  })
})

describe('agent config: Askar store key', () => {
  let originalEnv: NodeJS.ProcessEnv

  beforeEach(() => {
    originalEnv = { ...process.env }
    delete process.env.AGENT_LABEL
    delete process.env.AGENT_WALLET_KEY
  })

  afterEach(() => {
    process.env = originalEnv
  })

  it('opens the store with AGENT_WALLET_KEY', () => {
    process.env.AGENT_LABEL = 'Custom'
    process.env.AGENT_WALLET_KEY = 'configured-wallet-key'

    const { askarStoreConfig } = agentConfig()

    expect(askarStoreConfig.key).toBe('configured-wallet-key')
    expect(askarStoreConfig.id).toBe('Custom-wallet-id')
    // Askar's default key derivation, Argon2i
    expect(askarStoreConfig.keyDerivationMethod).toBeUndefined()
  })

  it.each([
    ['unset', undefined],
    ['empty', ''],
  ])('derives the key from the label when AGENT_WALLET_KEY is %s', (_label, value) => {
    if (value !== undefined) process.env.AGENT_WALLET_KEY = value

    expect(agentConfig().askarStoreConfig.key).toBe('Heka-wallet-key')
    expect(agentConfig().askarStoreConfig.key).toBe(INSECURE_DEFAULTS.AGENT_WALLET_KEY)

    process.env.AGENT_LABEL = 'Custom'
    expect(agentConfig().askarStoreConfig.key).toBe('Custom-wallet-key')
  })
})

const EU_ENV = [
  'MDOC_ISSUER_PROFILE',
  'VERIFIER_TRUST_SOURCES',
  'VERIFIER_TRUST_REFRESH_SECONDS',
  'EU_LOTL_URL',
  'EU_LOTL_SIGNER_CERTIFICATES',
  'EU_LOTL_SCHEME_TERRITORIES',
  'EU_LOTE_SOURCES',
  'EU_PID_CREDENTIAL_TYPES',
  // No longer read
  'EU_LOTE_URLS',
  'EU_LOTE_SIGNER_CERTIFICATES',
  'EU_TRUSTED_LIST_SERVICE_TYPES',
  'EU_LOTE_SERVICE_TYPES',
] as const

describe('agent config — startup validation', () => {
  let originalEnv: NodeJS.ProcessEnv

  beforeEach(() => {
    originalEnv = { ...process.env }
    for (const name of EU_ENV) delete process.env[name]
  })

  afterEach(() => {
    process.env = originalEnv
  })

  it('accepts the defaults', () => {
    expect(() => agentConfig()).not.toThrow()
  })

  describe('MDOC_ISSUER_PROFILE', () => {
    it.each(['mdl', 'mdl-us', 'mdl-eu', 'eudi-pid', 'eudi-eaa'])('accepts the named preset %s', (name) => {
      process.env.MDOC_ISSUER_PROFILE = name
      expect(agentConfig().mdocIssuerProfile).toBe(name)
    })

    it('refuses to start on an unknown profile name instead of falling back to mDL', () => {
      process.env.MDOC_ISSUER_PROFILE = 'eudi_pid'
      expect(() => agentConfig()).toThrow(
        /MDOC_ISSUER_PROFILE has an unknown value 'eudi_pid' \(allowed: mdl, mdl-us, mdl-eu, eudi-pid, eudi-eaa\)/,
      )
    })
  })

  describe('EU verifier trust sources', () => {
    const LOTE_URL = 'https://ec.example/lote/pid-providers.json'
    let signer: string
    let otherSigner: string
    const pem = (certificate: string) => `-----BEGIN CERTIFICATE-----\n${certificate}\n-----END CERTIFICATE-----`
    const setSources = (...sources: unknown[]) => {
      process.env.EU_LOTE_SOURCES = JSON.stringify(sources)
    }

    beforeAll(async () => {
      ;[signer, otherSigner] = (
        await Promise.all(['List Signer', 'Other List Signer'].map((name) => createTestCertificate(name)))
      ).map((certificate) => certificate.base64)
    })

    it('by default reads no EU list, and refreshes daily when one is enabled', () => {
      const config = agentConfig()

      expect(config.verifierTrustSources).toEqual(['registry', 'config'])
      expect(config.verifierTrustRefreshSeconds).toBe(86400)
      expect(config.euLoteSources).toEqual([])
      expect(config.euPidCredentialTypes).toEqual(['eu.europa.ec.eudi.pid.1', 'urn:eudi:pid:1'])
    })

    describe('lotl', () => {
      it('needs no variable: the URL has a default, and no signer means the set shipped in @owf/eudi-tl', () => {
        process.env.VERIFIER_TRUST_SOURCES = 'registry,lotl'

        const config = agentConfig()

        expect(config.verifierTrustSources).toEqual(['registry', 'lotl'])
        expect(config.euLotlUrl).toBe('https://ec.europa.eu/tools/lotl/eu-lotl.xml')
        expect(config.euLotlSignerCertificates).toEqual([])
        expect(config.euLotlSchemeTerritories).toEqual([])
      })

      it('takes its URL, signers (PEM or base64 DER) and territories from the variables', () => {
        process.env.EU_LOTL_URL = 'https://lotl.example/eu-lotl.xml'
        process.env.EU_LOTL_SIGNER_CERTIFICATES = `${pem(signer)}\n${pem(otherSigner)}`
        process.env.EU_LOTL_SCHEME_TERRITORIES = 'DE, FR'

        const config = agentConfig()

        expect(config.euLotlUrl).toBe('https://lotl.example/eu-lotl.xml')
        expect(config.euLotlSignerCertificates).toEqual([signer, otherSigner])
        expect(config.euLotlSchemeTerritories).toEqual(['DE', 'FR'])

        process.env.EU_LOTL_SIGNER_CERTIFICATES = `${signer},${otherSigner}`
        expect(agentConfig().euLotlSignerCertificates).toEqual([signer, otherSigner])
      })

      it('takes a signer whose key the agents cannot use: a list signer only has to be a certificate', () => {
        process.env.EU_LOTL_SIGNER_CERTIFICATES = RSA_PSS_KEY_CERTIFICATE
        process.env.EU_LOTE_SOURCES = JSON.stringify([{ url: LOTE_URL, signerCertificates: [RSA_PSS_KEY_CERTIFICATE] }])

        const config = agentConfig()

        expect(config.euLotlSignerCertificates).toEqual([RSA_PSS_KEY_CERTIFICATE])
        expect(config.euLoteSources[0].signerCertificates).toEqual([RSA_PSS_KEY_CERTIFICATE])
      })

      it('refuses a signer that is not a certificate and a URL that is not http(s)', () => {
        process.env.EU_LOTL_SIGNER_CERTIFICATES = 'MIIB_COMMISSION'
        expect(() => agentConfig()).toThrow(
          /EU_LOTL_SIGNER_CERTIFICATES holds a value that is not an X\.509 certificate/,
        )

        delete process.env.EU_LOTL_SIGNER_CERTIFICATES
        process.env.EU_LOTL_URL = 'ftp://lotl.example/eu-lotl.xml'
        expect(() => agentConfig()).toThrow(/EU_LOTL_URL must be an http\(s\) URL/)
      })
    })

    describe('lote', () => {
      it('requires EU_LOTE_SOURCES to name a list', () => {
        process.env.VERIFIER_TRUST_SOURCES = 'lote'
        expect(() => agentConfig()).toThrow(/includes lote, which requires EU_LOTE_SOURCES to name at least one list/)

        process.env.EU_LOTE_SOURCES = '[]'
        expect(() => agentConfig()).toThrow(/includes lote, which requires EU_LOTE_SOURCES/)

        setSources({ url: LOTE_URL, signerCertificates: [signer] })
        expect(agentConfig().verifierTrustSources).toEqual(['lote'])
      })

      it('the variables it had before count for nothing', () => {
        process.env.VERIFIER_TRUST_SOURCES = 'lote'
        process.env.EU_LOTE_URLS = LOTE_URL
        process.env.EU_LOTE_SIGNER_CERTIFICATES = signer

        expect(() => agentConfig()).toThrow(/includes lote, which requires EU_LOTE_SOURCES/)
      })

      it('a source validates against the EU profiles unless it says `schema`, and pins its own signers', () => {
        setSources(
          { url: LOTE_URL, signerCertificates: [pem(signer)] },
          { url: 'https://de.example/pid.jwt', signerCertificates: [signer, otherSigner], validation: 'schema' },
          { url: 'https://fr.example/pid.jwt', signerCertificates: [otherSigner], territories: ['FR', 'EU'] },
        )

        expect(agentConfig().euLoteSources).toEqual([
          { url: LOTE_URL, signerCertificates: [signer], validation: 'profile' },
          { url: 'https://de.example/pid.jwt', signerCertificates: [signer, otherSigner], validation: 'schema' },
          {
            url: 'https://fr.example/pid.jwt',
            signerCertificates: [otherSigner],
            validation: 'profile',
            territories: ['FR', 'EU'],
          },
        ])
      })

      it.each([
        ['not JSON', '{', /EU_LOTE_SOURCES must be a JSON array/],
        ['not an array', '{"url":"https://ec.example"}', /EU_LOTE_SOURCES must be a JSON array/],
        ['an entry that is no object', '["https://ec.example"]', /EU_LOTE_SOURCES\[0\] must be an object/],
      ])('refuses a value that is %s', (_name, value, message) => {
        process.env.EU_LOTE_SOURCES = value

        expect(() => agentConfig()).toThrow(message)
      })

      it.each([
        ['no url', { url: undefined }, /EU_LOTE_SOURCES\[1\]\.url must be an http\(s\) URL/],
        [
          'a url that is not http(s)',
          { url: 'file:///etc/list' },
          /EU_LOTE_SOURCES\[1\]\.url must be an http\(s\) URL/,
        ],
        ['no signer', { signerCertificates: undefined }, /\[1\]\.signerCertificates must be a non-empty array/],
        ['an empty signer list', { signerCertificates: [] }, /\[1\]\.signerCertificates must be a non-empty array/],
        [
          'a signer that is no string',
          { signerCertificates: [1] },
          /\[1\]\.signerCertificates must be a non-empty array/,
        ],
        [
          'a signer that is no certificate',
          { signerCertificates: ['MIIB_COMMISSION'] },
          /\[1\]\.signerCertificates holds a value that is not an X\.509 certificate/,
        ],
        ['an unknown validation level', { validation: 'strict' }, /\[1\]\.validation must be "profile" or "schema"/],
        ['territories that are no list', { territories: 'DE' }, /\[1\]\.territories must be a non-empty array/],
        ['an empty list of territories', { territories: [] }, /\[1\]\.territories must be a non-empty array/],
        ['a territory in lower case', { territories: ['de'] }, /\[1\]\.territories must be a non-empty array/],
        [
          'territories for a list that is not validated against a profile',
          { validation: 'schema', territories: ['DE'] },
          /\[1\]\.territories applies to "profile" validation only/,
        ],
        [
          'a property it does not know',
          { signerCertificate: 'x', serviceTypes: [] },
          /\[1\] has unknown properties: signerCertificate, serviceTypes/,
        ],
      ])('refuses a source with %s, also while the source is off', (_name, overrides, message) => {
        setSources(
          { url: LOTE_URL, signerCertificates: [signer] },
          { url: 'https://de.example/pid.jwt', signerCertificates: [signer], ...overrides },
        )

        expect(() => agentConfig()).toThrow(message)
      })

      it('refuses the same list twice', () => {
        setSources(
          { url: LOTE_URL, signerCertificates: [signer] },
          { url: LOTE_URL, signerCertificates: [otherSigner] },
        )

        expect(() => agentConfig()).toThrow(
          /EU_LOTE_SOURCES names https:\/\/ec\.example\/lote\/pid-providers\.json more than once/,
        )
      })
    })

    it('the variables that narrowed the service types are gone: which services become anchors is fixed', () => {
      // Values the narrowing refused
      process.env.EU_TRUSTED_LIST_SERVICE_TYPES = 'http://uri.etsi.org/TrstSvc/Svctype/TSA/QTST'
      process.env.EU_LOTE_SERVICE_TYPES = 'http://uri.etsi.org/19602/SvcType/WRPAC/Issuance'

      const config = agentConfig()

      expect(Object.keys(config).filter((key) => /serviceTypes|euLoteUrls|euLoteSigner/i.test(key))).toEqual([])
    })

    it('EU_PID_CREDENTIAL_TYPES replaces the default PID types; an empty value keeps them', () => {
      process.env.EU_PID_CREDENTIAL_TYPES = 'urn:example:pid, eu.example.pid.1'
      expect(agentConfig().euPidCredentialTypes).toEqual(['urn:example:pid', 'eu.example.pid.1'])

      process.env.EU_PID_CREDENTIAL_TYPES = ''
      expect(agentConfig().euPidCredentialTypes).toEqual(['eu.europa.ec.eudi.pid.1', 'urn:eudi:pid:1'])
    })

    it('VERIFIER_TRUST_REFRESH_SECONDS has to be a positive whole number', () => {
      process.env.VERIFIER_TRUST_REFRESH_SECONDS = '3600'
      expect(agentConfig().verifierTrustRefreshSeconds).toBe(3600)

      for (const value of ['0', '-5', '1.5', 'daily']) {
        process.env.VERIFIER_TRUST_REFRESH_SECONDS = value
        expect(() => agentConfig()).toThrow(/VERIFIER_TRUST_REFRESH_SECONDS must be a positive integer/)
      }
    })

    it('VERIFIER_TRUST_REFRESH_SECONDS is at most 2147483, the longest delay of a Node.js timer, and says so', () => {
      process.env.VERIFIER_TRUST_REFRESH_SECONDS = '2147483'
      expect(agentConfig().verifierTrustRefreshSeconds).toBe(2147483)

      process.env.VERIFIER_TRUST_REFRESH_SECONDS = '2147484'
      expect(() => agentConfig()).toThrow('VERIFIER_TRUST_REFRESH_SECONDS is at most 2147483')
    })

    it('TRUST_LIST_PARTNER_CERTIFICATES is parsed at startup whichever sources are on: base64 DER, or a refusal', async () => {
      const [partnerA, partnerB] = (
        await Promise.all([createTestCertificate('Partner A'), createTestCertificate('Partner B')])
      ).map((certificate) => certificate.base64)
      const pem = `-----BEGIN CERTIFICATE-----\n${partnerB.match(/.{1,64}/g)?.join('\n')}\n-----END CERTIFICATE-----`

      process.env.VERIFIER_TRUST_SOURCES = 'registry'
      process.env.TRUST_LIST_PARTNER_CERTIFICATES = partnerA
      expect(agentConfig().trustListPartnerCertificates).toEqual([partnerA])
      process.env.TRUST_LIST_PARTNER_CERTIFICATES = pem
      expect(agentConfig().trustListPartnerCertificates).toEqual([partnerB])

      for (const sources of ['registry', 'registry,config']) {
        process.env.VERIFIER_TRUST_SOURCES = sources
        process.env.TRUST_LIST_PARTNER_CERTIFICATES = `${partnerA},bm90IGEgY2VydGlmaWNhdGU=`
        expect(() => agentConfig()).toThrow(
          'TRUST_LIST_PARTNER_CERTIFICATES holds a value that is not an X.509 certificate',
        )
      }
    })

    it('refuses an unknown source', () => {
      process.env.VERIFIER_TRUST_SOURCES = 'registry,vical'
      expect(() => agentConfig()).toThrow(/VERIFIER_TRUST_SOURCES contains an unknown source 'vical'/)
    })
  })
})

const ACCESS_CERTIFICATE_ENV = [
  'ACCESS_CERTIFICATE_ORGANIZATION_NAME',
  'ACCESS_CERTIFICATE_ORGANIZATION_IDENTIFIER',
  'ACCESS_CERTIFICATE_COUNTRY',
  'ACCESS_CERTIFICATE_COMMON_NAME',
  'ACCESS_CERTIFICATE_CPS_URI',
  'ACCESS_CERTIFICATE_CONTACT_URI',
  'ACCESS_CERTIFICATE_CONTACT_EMAIL',
  'ACCESS_CERTIFICATE_CONTACT_PHONE',
] as const

describe('agent config: the organisation named in access certificates', () => {
  let originalEnv: NodeJS.ProcessEnv

  beforeEach(() => {
    originalEnv = { ...process.env }
    for (const name of ACCESS_CERTIFICATE_ENV) delete process.env[name]
  })

  afterEach(() => {
    process.env = originalEnv
  })

  it('falls back to the placeholders, which have the form of real values', () => {
    expect(agentConfig().accessCertificate).toEqual({
      subject: {
        commonName: INSECURE_DEFAULTS.ACCESS_CERTIFICATE_ORGANIZATION_NAME,
        organizationName: INSECURE_DEFAULTS.ACCESS_CERTIFICATE_ORGANIZATION_NAME,
        organizationIdentifier: INSECURE_DEFAULTS.ACCESS_CERTIFICATE_ORGANIZATION_IDENTIFIER,
        countryName: INSECURE_DEFAULTS.ACCESS_CERTIFICATE_COUNTRY,
      },
      cpsUri: INSECURE_DEFAULTS.ACCESS_CERTIFICATE_CPS_URI,
      contact: { uris: [INSECURE_DEFAULTS.ACCESS_CERTIFICATE_CONTACT_URI], emails: [], phoneNumbers: [] },
    })
  })

  it('takes the configured organisation; the common name defaults to its name', () => {
    process.env.ACCESS_CERTIFICATE_ORGANIZATION_NAME = 'Example Operator GmbH'
    process.env.ACCESS_CERTIFICATE_ORGANIZATION_IDENTIFIER = 'VATDE-123456789'
    process.env.ACCESS_CERTIFICATE_COUNTRY = 'DE'
    process.env.ACCESS_CERTIFICATE_CPS_URI = 'https://operator.example/cps'
    process.env.ACCESS_CERTIFICATE_CONTACT_URI = 'https://operator.example/support'
    process.env.ACCESS_CERTIFICATE_CONTACT_EMAIL = 'support@operator.example'
    process.env.ACCESS_CERTIFICATE_CONTACT_PHONE = '+4930000000'

    expect(agentConfig().accessCertificate).toEqual({
      subject: {
        commonName: 'Example Operator GmbH',
        organizationName: 'Example Operator GmbH',
        organizationIdentifier: 'VATDE-123456789',
        countryName: 'DE',
      },
      cpsUri: 'https://operator.example/cps',
      contact: {
        uris: ['https://operator.example/support'],
        emails: ['support@operator.example'],
        phoneNumbers: ['+4930000000'],
      },
    })

    process.env.ACCESS_CERTIFICATE_COMMON_NAME = 'Example Verifier'
    expect(agentConfig().accessCertificate.subject.commonName).toBe('Example Verifier')
  })

  it.each([
    ['ACCESS_CERTIFICATE_CONTACT_EMAIL', 'support@operator.example', { emails: ['support@operator.example'] }],
    ['ACCESS_CERTIFICATE_CONTACT_PHONE', '+4930000000', { phoneNumbers: ['+4930000000'] }],
  ])('adds no placeholder contact URI when only %s is set', (name, value, expected) => {
    process.env[name] = value

    expect(agentConfig().accessCertificate.contact).toEqual({ uris: [], emails: [], phoneNumbers: [], ...expected })
  })

  it.each(['NTRDE-HRB12345', 'VATDE-123456789', 'LEIXG-529900T8BM49AURSDO55', 'PSDES-BDE-3DFD21'])(
    'accepts the semantic identifier %s',
    (identifier) => {
      process.env.ACCESS_CERTIFICATE_ORGANIZATION_IDENTIFIER = identifier

      expect(agentConfig().accessCertificate.subject.organizationIdentifier).toBe(identifier)
    },
  )

  it.each([
    ['ACCESS_CERTIFICATE_ORGANIZATION_IDENTIFIER', 'HRB12345', /ORGANIZATION_IDENTIFIER must be a semantic identifier/],
    ['ACCESS_CERTIFICATE_ORGANIZATION_IDENTIFIER', 'ntrde-HRB12345', /ORGANIZATION_IDENTIFIER must be a semantic/],
    ['ACCESS_CERTIFICATE_ORGANIZATION_IDENTIFIER', 'VATGR-123456789', /Greece is written EL/],
    ['ACCESS_CERTIFICATE_COUNTRY', 'Germany', /ACCESS_CERTIFICATE_COUNTRY must be an ISO 3166-1 alpha-2/],
    ['ACCESS_CERTIFICATE_COUNTRY', 'de', /ACCESS_CERTIFICATE_COUNTRY must be an ISO 3166-1 alpha-2/],
    ['ACCESS_CERTIFICATE_CPS_URI', 'operator.example/cps', /ACCESS_CERTIFICATE_CPS_URI must be an http\(s\) URL/],
    ['ACCESS_CERTIFICATE_CONTACT_URI', 'mailto:support@operator.example', /CONTACT_URI must be an http\(s\) URL/],
    ['ACCESS_CERTIFICATE_CONTACT_EMAIL', 'support', /ACCESS_CERTIFICATE_CONTACT_EMAIL must be an e-mail address/],
    ['ACCESS_CERTIFICATE_CONTACT_PHONE', '030 000000', /ACCESS_CERTIFICATE_CONTACT_PHONE must be an international/],
  ])('refuses to start with %s=%s', (name, value, message) => {
    process.env[name] = value

    expect(() => agentConfig()).toThrow(message)
  })

  it('names every invalid value at once', () => {
    process.env.ACCESS_CERTIFICATE_ORGANIZATION_IDENTIFIER = 'HRB12345'
    process.env.ACCESS_CERTIFICATE_COUNTRY = 'Germany'

    expect(() => agentConfig()).toThrow(
      /The access certificate configuration is invalid:\n - ACCESS_CERTIFICATE_ORGANIZATION_IDENTIFIER .*\n - ACCESS_CERTIFICATE_COUNTRY /,
    )
  })
})

/** The variables of the X.509 signing, mdoc issuer and trust features, which the compose files pass through. */
const X509_FEATURE_ENV = [
  ...ACCESS_CERTIFICATE_ENV,
  'MDOC_ISSUER_PROFILE',
  'MDOC_ISSUER_COUNTRY',
  'MDOC_ISSUER_AUTHORITY',
  'MDOC_ISSUER_ORGANIZATION_IDENTIFIER',
  'MDOC_ISSUER_CERTIFICATE_POLICY_OID',
  'MDOC_DEFAULT_DOCTYPE',
  'TRUST_LIST_SCHEME_OPERATOR',
  'TRUST_LIST_PARTNER_CERTIFICATES',
  'TRUST_LIST_POINTERS',
  'VERIFIER_TRUST_SOURCES',
  'VERIFIER_TRUST_REFRESH_SECONDS',
  'EU_LOTL_URL',
  'EU_LOTL_SIGNER_CERTIFICATES',
  'EU_LOTL_SCHEME_TERRITORIES',
  'EU_LOTE_SOURCES',
  'EU_PID_CREDENTIAL_TYPES',
] as const

describe('agent config: an empty variable counts as unset', () => {
  let originalEnv: NodeJS.ProcessEnv

  beforeEach(() => {
    originalEnv = { ...process.env }
    for (const name of X509_FEATURE_ENV) delete process.env[name]
  })

  afterEach(() => {
    process.env = originalEnv
  })

  // A compose pass-through (`VAR: ${VAR:-}`) hands the service an empty string for every variable nobody set
  it('gives the same configuration with every variable of the X.509 and trust features empty as with none set', () => {
    // The OID4VC express app is a new function on every call
    const comparable = (config: ReturnType<typeof agentConfig>) => ({
      ...config,
      oidConfig: { ...config.oidConfig, app: undefined },
    })
    const unset = comparable(agentConfig())

    for (const name of X509_FEATURE_ENV) process.env[name] = ''

    expect(comparable(agentConfig())).toEqual(unset)
  })
})
