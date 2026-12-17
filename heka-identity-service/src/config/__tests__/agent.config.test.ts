import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import agentConfig from 'config/agent'
import { INSECURE_DEFAULTS } from 'config/insecure-defaults'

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
  'EU_LOTL_URL',
  'EU_LOTL_SIGNER_CERTIFICATES',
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
    it('lotl requires EU_LOTL_URL and EU_LOTL_SIGNER_CERTIFICATES', () => {
      process.env.VERIFIER_TRUST_SOURCES = 'registry,lotl'
      expect(() => agentConfig()).toThrow(/includes lotl, which requires EU_LOTL_URL and EU_LOTL_SIGNER_CERTIFICATES/)

      process.env.EU_LOTL_URL = 'https://ec.europa.eu/tools/lotl/eu-lotl.xml'
      expect(() => agentConfig()).toThrow(/includes lotl/)

      process.env.EU_LOTL_SIGNER_CERTIFICATES = 'MIIB_COMMISSION'
      expect(agentConfig().verifierTrustSources).toEqual(['registry', 'lotl'])
    })

    it('lote requires EU_LOTE_URLS and EU_LOTE_SIGNER_CERTIFICATES', () => {
      process.env.VERIFIER_TRUST_SOURCES = 'lote'
      expect(() => agentConfig()).toThrow(/includes lote, which requires EU_LOTE_URLS and EU_LOTE_SIGNER_CERTIFICATES/)

      process.env.EU_LOTE_URLS = 'https://ec.example/lote/pid-providers.json'
      process.env.EU_LOTE_SIGNER_CERTIFICATES = 'MIIB_COMMISSION'
      expect(agentConfig().verifierTrustSources).toEqual(['lote'])
    })

    it('the EU variables are not required while their source is off', () => {
      process.env.VERIFIER_TRUST_SOURCES = 'registry,config'
      expect(() => agentConfig()).not.toThrow()
    })

    it('EU_TRUSTED_LIST_SERVICE_TYPES may only narrow to credential-issuer service types', () => {
      process.env.EU_TRUSTED_LIST_SERVICE_TYPES = 'http://uri.etsi.org/TrstSvc/Svctype/EAA/Q'
      expect(() => agentConfig()).not.toThrow()

      process.env.EU_TRUSTED_LIST_SERVICE_TYPES =
        'http://uri.etsi.org/TrstSvc/Svctype/CA/QC, http://uri.etsi.org/TrstSvc/Svctype/TSA/QTST'
      expect(() => agentConfig()).toThrow(
        /EU_TRUSTED_LIST_SERVICE_TYPES may only narrow the credential-issuer service types .*not allowed: http:\/\/uri\.etsi\.org\/TrstSvc\/Svctype\/TSA\/QTST/,
      )
    })

    it('EU_LOTE_SERVICE_TYPES may only narrow to credential-issuer service types', () => {
      process.env.EU_LOTE_SERVICE_TYPES = 'http://uri.etsi.org/19602/SvcType/PID/Issuance'
      expect(() => agentConfig()).not.toThrow()

      process.env.EU_LOTE_SERVICE_TYPES = 'http://uri.etsi.org/19602/SvcType/WRPAC/Issuance'
      expect(() => agentConfig()).toThrow(
        /EU_LOTE_SERVICE_TYPES may only narrow the credential-issuer service types .*not allowed: http:\/\/uri\.etsi\.org\/19602\/SvcType\/WRPAC\/Issuance/,
      )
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
