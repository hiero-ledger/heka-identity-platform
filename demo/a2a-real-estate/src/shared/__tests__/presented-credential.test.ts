import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { ROLE_CREDENTIAL_VCT } from '../../core/types'
import { VerificationSessionRecord } from '../identity-service'
import {
  assertPresentedCredentialValid,
  evaluateOfficerPresentation,
  PresentationPolicy,
  PresentationRefused,
  readPresentedCredential,
  refusalForFailedSession,
} from '../presented-credential'

const TRUSTCO = 'did:hedera:testnet:trustco_0.0.1'
const STATUS_LIST_URL = 'http://localhost:3000/token-status-lists/list-1'
const STATUS = { status_list: { idx: 3, uri: STATUS_LIST_URL } }

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
const digest = (disclosure: string) => createHash('sha256').update(disclosure, 'ascii').digest('base64url')

/** Build a compact SD-JWT presentation the way an issuer + holder would, minus the signatures. */
function token(
  overrides: Record<string, unknown> = {},
  disclosed: Record<string, unknown> = { role: 'Finance Data Officer', org: 'TrustCo' }
) {
  const disclosures = Object.entries(disclosed).map(([name, value]) => b64([`salt-${name}`, name, value]))
  const payload = {
    vct: ROLE_CREDENTIAL_VCT,
    iss: TRUSTCO,
    cnf: { kid: 'did:key:z6MkHolder#key-1' },
    status: STATUS,
    _sd_alg: 'sha-256',
    _sd: disclosures.map(digest),
    ...overrides,
  }
  const issuerJwt = `${b64({ alg: 'EdDSA' })}.${b64(payload)}.sig`
  const kbJwt = `${b64({ typ: 'kb+jwt' })}.${b64({ aud: 'did:key:verifier', sd_hash: 'x' })}.sig`
  return `${issuerJwt}~${disclosures.join('~')}~${kbJwt}`
}

const session = (
  over: Partial<VerificationSessionRecord> = {},
  vpToken: unknown = token()
): VerificationSessionRecord => ({
  id: 'session-1',
  state: 'ResponseVerified',
  sharedAttributes: { role: 'ignored', org: 'ignored' },
  authorizationResponsePayload: { vp_token: vpToken, presentation_submission: {} },
  ...over,
})

const policy = (over: Partial<PresentationPolicy> = {}): PresentationPolicy => ({
  trustedIssuers: [TRUSTCO],
  requiredVct: ROLE_CREDENTIAL_VCT,
  statusListOrigin: 'http://localhost:3000',
  credentialLabel: 'Finance Data Officer',
  requiredClaims: { role: 'Finance Data Officer' },
  ...over,
})

const refusal = async (promise: Promise<unknown>) => {
  try {
    await promise
  } catch (error) {
    return error as PresentationRefused
  }
  throw new Error('expected a refusal')
}

/** The refusal a synchronous call throws. */
const thrown = (call: () => unknown) => {
  try {
    call()
  } catch (error) {
    return error as PresentationRefused
  }
  throw new Error('expected a refusal')
}

describe('readPresentedCredential', () => {
  it('reads issuer, type, holder, claims and the status pointer from the vp_token, not from sharedAttributes', () => {
    const presented = readPresentedCredential(session())

    expect(presented).toMatchObject({
      sessionId: 'session-1',
      vct: ROLE_CREDENTIAL_VCT,
      issuer: TRUSTCO,
      holder: 'did:key:z6MkHolder#key-1',
      status: STATUS,
    })
    expect(presented.claims.role).toBe('Finance Data Officer')
    expect(presented.vpToken).toBe(token())
    expect(presented.verifiedAt).toMatch(/^\d{4}-/)
  })

  it('accepts a vp_token given as an array', () => {
    expect(readPresentedCredential(session({}, [token()])).issuer).toBe(TRUSTCO)
  })

  it('refuses a session that is not verified', async () => {
    const error = await refusal(
      Promise.resolve().then(() => readPresentedCredential(session({ state: 'RequestUriRetrieved' })))
    )
    expect(error).toBeInstanceOf(PresentationRefused)
    expect(error.reason).toBe('not-verified')
    expect(error.message).toBe('no verified presentation yet (session is RequestUriRetrieved)')
  })

  it('refuses a verified session without a vp_token as malformed', async () => {
    const error = await refusal(
      Promise.resolve().then(() => readPresentedCredential(session({ authorizationResponsePayload: {} })))
    )
    expect(error).toBeInstanceOf(PresentationRefused)
    expect(error.reason).toBe('malformed')
    expect(error.message).toBe('presentation could not be decoded: vp_token is missing')
  })

  it('refuses a vp_token array that does not hold exactly one presentation', async () => {
    const error = await refusal(Promise.resolve().then(() => readPresentedCredential(session({}, [token(), token()]))))
    expect(error).toBeInstanceOf(PresentationRefused)
    expect(error.reason).toBe('malformed')
    expect(error.message).toBe('presentation could not be decoded: expected exactly one presentation, got 2')
  })

  it('refuses a vp_token that cannot be decoded, rather than throwing a plain error', async () => {
    const error = await refusal(Promise.resolve().then(() => readPresentedCredential(session({}, 'eyJ.eyJ.sig'))))
    expect(error).toBeInstanceOf(PresentationRefused)
    expect(error.reason).toBe('malformed')
    expect(error.message).toMatch(/^presentation could not be decoded: /)
  })
})

describe('assertPresentedCredentialValid', () => {
  it('returns the status entry Heka checked for a credential from the trusted issuer', () => {
    const presented = readPresentedCredential(session())
    const check = assertPresentedCredentialValid(presented, policy())

    expect(check).toEqual({ uri: STATUS_LIST_URL, idx: 3, revoked: false, checkedAt: presented.verifiedAt })
  })

  it('refuses an issuer this relying party does not trust', () => {
    const presented = readPresentedCredential(session({}, token({ iss: 'did:hedera:testnet:someone_0.0.9' })))
    const error = thrown(() => assertPresentedCredentialValid(presented, policy()))
    expect(error.reason).toBe('untrusted-issuer')
    expect(error.message).toBe(
      'credential issued by did:hedera:testnet:someone_0.0.9, which this relying party does not trust'
    )
  })

  it('refuses a credential without a status pointer', () => {
    const presented = readPresentedCredential(session({}, token({ status: undefined })))
    const error = thrown(() => assertPresentedCredentialValid(presented, policy()))
    expect(error.reason).toBe('no-status')
    expect(error.message).toBe('credential carries no status pointer and cannot be revoked')
  })

  it('refuses a status pointer outside the issuer service', () => {
    const presented = readPresentedCredential(
      session({}, token({ status: { status_list: { idx: 3, uri: 'http://evil.example/list' } } }))
    )
    const error = thrown(() => assertPresentedCredentialValid(presented, policy()))
    expect(error.reason).toBe('foreign-status-list')
  })

  it('refuses a status pointer that is not a URL as foreign', () => {
    const presented = readPresentedCredential(
      session({}, token({ status: { status_list: { idx: 3, uri: 'not a url' } } }))
    )
    const error = thrown(() => assertPresentedCredentialValid(presented, policy()))
    expect(error.reason).toBe('foreign-status-list')
    expect(error.message).toBe("credential points at a status list outside the issuer's service")
  })

  it('refuses a credential whose disclosed role is not the required one', () => {
    const presented = readPresentedCredential(session({}, token({}, { role: 'Warehouse Clerk', org: 'TrustCo' })))
    const error = thrown(() => assertPresentedCredentialValid(presented, policy()))
    expect(error).toBeInstanceOf(PresentationRefused)
    expect(error.reason).toBe('wrong-role')
    expect(error.message).toBe('credential claim "role" is "Warehouse Clerk", expected "Finance Data Officer"')
  })

  it('refuses a credential of the wrong type', () => {
    const presented = readPresentedCredential(session({}, token({ vct: 'urn:heka:resource-passport:v1' })))
    const error = thrown(() => assertPresentedCredentialValid(presented, policy()))
    expect(error.reason).toBe('wrong-type')
    expect(error.message).toBe(`credential is not a ${ROLE_CREDENTIAL_VCT}`)
  })
})

describe('refusalForFailedSession', () => {
  const failed = (errorMessage?: string) => session({ state: 'Error', errorMessage })

  it('names a revoked credential with the message the demo shows', () => {
    const error = refusalForFailedSession(failed('Status is not valid'), 'Finance Data Officer')
    expect(error.reason).toBe('revoked')
    expect(error.message).toBe('the Finance Data Officer credential has been revoked by its issuer')
  })

  it('names an unreadable status list (fail closed)', () => {
    const error = refusalForFailedSession(
      failed('Status verification failed: Received invalid response with status 503 when fetching status list'),
      'Finance Data Officer'
    )
    expect(error.reason).toBe('status-unavailable')
    expect(error.message).toMatch(/^status list unavailable, refusing to assume valid: /)
  })

  it('passes any other verifier error on as not verified', () => {
    const error = refusalForFailedSession(failed('Invalid key binding JWT'), 'Finance Data Officer')
    expect(error.reason).toBe('not-verified')
    expect(error.message).toBe('presentation rejected by the verifier: Invalid key binding JWT')
  })

  it('says so when the verifier gave no reason', () => {
    expect(refusalForFailedSession(failed(), 'Finance Data Officer').message).toBe(
      'presentation rejected by the verifier: the verifier rejected the presentation'
    )
  })
})

describe('evaluateOfficerPresentation', () => {
  const deps = (over: Partial<Parameters<typeof evaluateOfficerPresentation>[1]> = {}) => ({
    trustedIssuer: TRUSTCO,
    statusListOrigin: 'http://localhost:3000',
    log: () => undefined,
    ...over,
  })

  it('returns what was presented and the status entry that was checked', () => {
    const { presented, status } = evaluateOfficerPresentation(session(), deps())
    expect(presented.claims.role).toBe('Finance Data Officer')
    expect(status).toMatchObject({ idx: 3, revoked: false })
  })

  it('refuses when no trusted issuer is configured, without reading the presentation', () => {
    const error = thrown(() => evaluateOfficerPresentation(session(), deps({ trustedIssuer: undefined })))
    expect(error.reason).toBe('untrusted-issuer')
    expect(error.presented).toBeUndefined()
  })

  it('attaches what was presented to a refusal, and logs a foreign status list', () => {
    const lines: string[] = []
    const error = thrown(() =>
      evaluateOfficerPresentation(
        session({}, token({ status: { status_list: { idx: 3, uri: 'http://evil.example/list' } } })),
        deps({ log: (line) => lines.push(line) })
      )
    )
    expect(error.reason).toBe('foreign-status-list')
    expect(error.presented?.issuer).toBe(TRUSTCO)
    expect(lines.join(' ')).toMatch(/http:\/\/evil\.example is not http:\/\/localhost:3000/)
  })
})

describe('against a real presentation', () => {
  /** Captured from the live Identity Service by `yarn capture:presentation`; the decoder tests use the same file. */
  const FIXTURE = readFileSync(
    resolve(__dirname, '../../core/__tests__/fixtures/officer-presentation.sd-jwt'),
    'utf8'
  ).trim()

  // Captured before Heka issued token status lists: the credential carries the old app-layer
  // `credentialStatus` claim and no `status`. Recapture it with `yarn capture:presentation` from a
  // credential issued with a token status list.
  it('refuses the captured officer presentation, which predates token status lists, as unrevocable', () => {
    const presented = readPresentedCredential(session({}, FIXTURE))
    const error = thrown(() =>
      assertPresentedCredentialValid(presented, {
        trustedIssuers: [presented.issuer],
        requiredVct: ROLE_CREDENTIAL_VCT,
        statusListOrigin: 'http://localhost:3000',
        credentialLabel: 'Finance Data Officer',
        requiredClaims: { role: 'Finance Data Officer' },
      })
    )

    expect(error.reason).toBe('no-status')
  })
})
