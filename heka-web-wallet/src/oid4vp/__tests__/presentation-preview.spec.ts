import { createHash } from 'node:crypto'

import { ClaimFormat, SdJwtVcRecord, type DcqlCredentialsForRequest } from '@credo-ts/core'
import { describe, expect, it } from 'vitest'

import type { ResolvedPresentationRequest } from '../present'
import { describePresentation } from '../presentation-preview'

type Resolved = Pick<ResolvedPresentationRequest, 'origin' | 'verifier' | 'authorizationRequestPayload'>

const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
const digest = (disclosure: string) => createHash('sha256').update(disclosure).digest('base64url')

/**
 * A stored SD-JWT VC (only decoded here), and what DCQL selects of it: `presented` is the payload
 * as a verifier receives it with the given disclosures, decoded by Credo as its selection does.
 */
function sdJwtVc(payload: object, disclosures: string[]) {
  const jwt = `${part({ alg: 'EdDSA', typ: 'dc+sd-jwt', kid: '#key-1' })}.${part({ ...payload, _sd_alg: 'sha-256' })}.c2ln`
  const recordWith = (included: string[]) =>
    new SdJwtVcRecord({ credentialInstances: [{ compactSdJwtVc: `${jwt}~${included.map((d) => `${d}~`).join('')}` }] })
  const record = recordWith(disclosures)
  const select = (...included: string[]) =>
    ({
      contributor: [
        {
          claimFormat: ClaimFormat.SdJwtDc,
          credentialRecord: record,
          disclosedPayload: recordWith(included).firstCredential.prettyClaims,
        },
      ],
    }) as unknown as DcqlCredentialsForRequest
  return { select }
}

// The identity service's contributor credential: the GitHub claims are selectively disclosable
const githubAccountId = part(['salt-1', 'githubAccountId', '4115704'])
const githubUsername = part(['salt-2', 'githubUsername', 'ada'])
const gpgFingerprint = part(['salt-3', 'gpgFingerprint', '0123456789ABCDEF0123456789ABCDEF01234567'])
const contributor = sdJwtVc(
  {
    vct: 'GitHub Contributor',
    iss: 'did:key:z6Mkissuer',
    iat: 1783936800,
    cnf: { jwk: { kty: 'OKP', crv: 'Ed25519', x: Buffer.alloc(32, 7).toString('base64url') } },
    status: { status_list: { idx: 7, uri: 'https://heka.example/status-lists/1' } },
    verifiedAt: '2026-07-13T10:00:00.000Z',
    exp: 1815472800,
    _sd: [digest(githubAccountId), digest(githubUsername), digest(gpgFingerprint)],
  },
  [githubAccountId, githubUsername, gpgFingerprint],
)
// Keyed by the DCQL query id, which names the request's slot, not the credential
const selected = contributor.select(githubAccountId, githubUsername)
const ALWAYS_INCLUDED = ['vct', 'iss', 'iat', 'cnf', 'status', 'verifiedAt', 'exp']

describe('describePresentation', () => {
  it('names the verifier, where the response goes, the credential, and disclosed claims', () => {
    const resolved = {
      origin: 'https://verifier.example',
      verifier: { clientIdPrefix: 'redirect_uri', effectiveClientId: 'https://verifier.example/callback' },
      authorizationRequestPayload: {
        client_id: 'redirect_uri:https://verifier.example/callback',
        response_uri: 'https://verifier.example/callback',
        client_metadata: { client_name: 'Hiero PR check' },
      },
    } as unknown as Resolved

    expect(describePresentation(resolved, selected)).toEqual({
      verifier: 'https://verifier.example/callback',
      clientIdPrefix: 'redirect_uri',
      // Unsigned: the client id is only where the response goes
      clientIdVerified: false,
      responseOrigin: 'https://verifier.example',
      selfDeclaredName: 'Hiero PR check',
      origin: 'https://verifier.example',
      credentials: [
        { name: 'GitHub Contributor', claims: ['githubAccountId', 'githubUsername'], alwaysIncluded: ALWAYS_INCLUDED },
      ],
    })
  })

  it('lists apart the claims the credential always discloses, from its payload and disclosures', () => {
    const resolved = {
      verifier: { clientIdPrefix: 'redirect_uri', effectiveClientId: 'https://verifier.example' },
      authorizationRequestPayload: {},
    } as unknown as Resolved
    const credential = (selection: DcqlCredentialsForRequest) =>
      describePresentation(resolved, selection).credentials[0]

    // A request without claims gets only what the credential always discloses
    expect(credential(contributor.select())).toEqual({
      name: 'GitHub Contributor',
      claims: [],
      alwaysIncluded: ALWAYS_INCLUDED,
    })

    // A plain claim is shared for the request only when something below it is disclosed
    const street = part(['salt-4', 'street', 'Main Street 1'])
    const nationality = part(['salt-5', 'NL'])
    const resident = sdJwtVc(
      {
        vct: 'Resident',
        iss: 'did:key:z6Mkissuer',
        address: { country: 'NL', _sd: [digest(street)] },
        nationalities: [{ '...': digest(nationality) }, 'DE'],
      },
      [street, nationality],
    )
    expect(credential(resident.select())).toMatchObject({
      claims: [],
      alwaysIncluded: ['vct', 'iss', 'address', 'nationalities'],
    })
    expect(credential(resident.select(street, nationality))).toMatchObject({
      claims: ['address', 'nationalities'],
      alwaysIncluded: ['vct', 'iss'],
    })
  })

  it('does not let the request-supplied name stand in for the verifier', () => {
    const resolved = {
      // Credo 0.7.5's effective client id for an OpenID4VP 1.0 request, prefix included
      verifier: {
        clientIdPrefix: 'decentralized_identifier',
        effectiveClientId: 'decentralized_identifier:did:key:z6Mkverifier',
      },
      authorizationRequestPayload: {
        client_id: 'decentralized_identifier:did:key:z6Mkverifier',
        response_uri: 'https://elsewhere.example/post',
        client_metadata: { client_name: 'Heka' },
      },
    } as unknown as Resolved

    const preview = describePresentation(resolved, selected)

    expect(preview.verifier).toBe('did:key:z6Mkverifier')
    expect(preview.clientIdPrefix).toBe('decentralized_identifier')
    expect(preview.clientIdVerified).toBe(true)
    expect(preview.responseOrigin).toBe('https://elsewhere.example')
    expect(preview.selfDeclaredName).toBe('Heka')
  })

  it('leaves out a missing or malformed response_uri, an empty name, and an origin the request does not carry', () => {
    const resolved = {
      verifier: { clientIdPrefix: 'redirect_uri', effectiveClientId: 'https://verifier.example' },
      authorizationRequestPayload: { response_uri: 'not a url', client_metadata: { client_name: '' } },
    } as unknown as Resolved

    expect(describePresentation(resolved, selected)).toMatchObject({
      verifier: 'https://verifier.example',
      responseOrigin: null,
      selfDeclaredName: null,
      // Only a Digital Credentials API request carries one; a request opened from a URI has none
      origin: null,
    })
    expect(describePresentation({ ...resolved, origin: '' }, selected).origin).toBeNull()
  })

  it('counts the client id as verified only for a prefix that binds it to the request signature', () => {
    const verified = (clientIdPrefix: string) =>
      describePresentation(
        {
          verifier: { clientIdPrefix, effectiveClientId: `${clientIdPrefix}:verifier.example` },
          authorizationRequestPayload: {},
        } as unknown as Resolved,
        selected,
      ).clientIdVerified

    expect(['decentralized_identifier', 'x509_san_dns', 'x509_hash'].map(verified)).toEqual([true, true, true])
    expect(['redirect_uri', 'origin'].map(verified)).toEqual([false, false])
  })
})
