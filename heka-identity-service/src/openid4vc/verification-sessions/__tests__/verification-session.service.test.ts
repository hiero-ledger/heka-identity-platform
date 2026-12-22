import type { DidDocument } from '@credo-ts/core'

import { OpenId4VcVerificationSessionState } from '@credo-ts/openid4vc'
import { createMock } from '@golevelup/ts-vitest'
import { InternalServerErrorException, UnprocessableEntityException } from '@nestjs/common'

import { TenantAgent } from 'common/agent'
import { X509SignerService } from 'x509-signing'

import {
  didRecordStub,
  didResolutionResultStub,
  verificationSessionRecordStub,
} from '../../../../test/helpers/mock-records'
import { selectSigningKey } from '../../../common/did-registrar/did-signing-key'
import { OpenId4VcVerificationSessionService } from '../verification-session.service'

// The key is chosen among those the wallet holds (`selectSigningKey`, tested on its own). Here the wallet holds every
// key: the first verification method of the right purposes is taken
vi.mock('../../../common/did-registrar/did-signing-key', async (importOriginal) => {
  const { signingKeyCandidates } =
    await vi.importActual<typeof import('../../../utils/oid4vc')>('../../../utils/oid4vc')
  return {
    ...(await importOriginal<typeof import('../../../common/did-registrar/did-signing-key')>()),
    selectSigningKey: vi.fn(
      (
        _tenantAgent: unknown,
        didDocument: DidDocument,
        purposes: Array<'assertionMethod' | 'authentication'>,
        keyId?: string,
      ) => Promise.resolve({ didUrl: signingKeyCandidates(didDocument, purposes, keyId)[0] }),
    ),
  }
})

describe('OpenId4VcVerificationSessionService', () => {
  let service: OpenId4VcVerificationSessionService
  let tenantAgent: TenantAgent

  const mockFindByQuery = vi.fn()
  const mockGetById = vi.fn()
  const mockDeleteById = vi.fn()
  const mockCreateAuthorizationRequest = vi.fn()
  const mockGetVerifiedAuthorizationResponse = vi.fn()
  const mockVerifyAuthorizationResponse = vi.fn()
  const mockLoadSigningCertificate = vi.fn()
  const mockGetSigner = vi.fn()

  const makeSessionRecord = (overrides: Record<string, unknown> = {}) =>
    verificationSessionRecordStub({
      id: 'vs-1',
      verifierId: 'verifier-1',
      state: OpenId4VcVerificationSessionState.RequestCreated,
      type: 'OpenId4VcVerificationSessionRecord',
      createdAt: new Date(),
      ...overrides,
    })

  beforeEach(() => {
    service = new OpenId4VcVerificationSessionService(
      createMock<X509SignerService>({ loadSigningCertificate: mockLoadSigningCertificate, get: mockGetSigner }),
    )

    mockFindByQuery.mockReset()
    mockGetById.mockReset()
    mockDeleteById.mockReset()
    mockCreateAuthorizationRequest.mockReset()
    mockGetVerifiedAuthorizationResponse.mockReset()
    mockVerifyAuthorizationResponse.mockReset()
    mockLoadSigningCertificate.mockReset()
    mockGetSigner.mockReset()

    tenantAgent = createMock<TenantAgent>({
      openid4vc: {
        verifier: {
          createAuthorizationRequest: mockCreateAuthorizationRequest,
          getVerifiedAuthorizationResponse: mockGetVerifiedAuthorizationResponse,
          verifyAuthorizationResponse: mockVerifyAuthorizationResponse,
        },
      },
      dependencyManager: {
        resolve: vi.fn().mockReturnValue({
          findByQuery: mockFindByQuery,
          getById: mockGetById,
          deleteById: mockDeleteById,
        }),
      },
      context: {},
      dids: {
        resolve: vi.fn(),
        getCreatedDids: vi.fn().mockResolvedValue([]),
      },
    })
  })

  describe('getVerificationSessionsByQuery', () => {
    test('should return verification sessions matching query', async () => {
      mockFindByQuery.mockResolvedValue([makeSessionRecord()])

      const result = await service.getVerificationSessionsByQuery(tenantAgent, {
        publicVerifierId: 'verifier-1',
      })

      expect(mockFindByQuery).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ verifierId: 'verifier-1' }),
      )
      expect(result).toHaveLength(1)
      expect(result[0].publicVerifierId).toBe('verifier-1')
    })
  })

  describe('getVerificationSession', () => {
    test('should return verification session by id when state is not ResponseVerified', async () => {
      mockGetById.mockResolvedValue(makeSessionRecord())

      const result = await service.getVerificationSession(tenantAgent, 'vs-1')

      expect(mockGetById).toHaveBeenCalledWith(expect.anything(), 'vs-1')
      expect(result.id).toBe('vs-1')
      expect(result.publicVerifierId).toBe('verifier-1')
      expect(result.sharedAttributes).toBeUndefined()
      expect(result.presentedCredentials).toBeUndefined()
      expect(mockGetVerifiedAuthorizationResponse).not.toHaveBeenCalled()
    })

    test('should extract attributes from sd-jwt presentation when state is ResponseVerified', async () => {
      mockGetById.mockResolvedValue(makeSessionRecord({ state: OpenId4VcVerificationSessionState.ResponseVerified }))

      mockGetVerifiedAuthorizationResponse.mockResolvedValue({
        presentationExchange: {
          presentations: [
            {
              claimFormat: 'dc+sd-jwt',
              header: { typ: 'vc+sd-jwt' },
              payload: { vct: 'https://example.com/vct', iss: 'did:key:z6Mk1234' },
              prettyClaims: {
                vct: 'https://example.com/vct',
                cnf: {},
                iss: 'did:key:z6Mk1234',
                iat: 123456,
                name: 'John Doe',
                age: 30,
              },
            },
          ],
        },
      })

      const result = await service.getVerificationSession(tenantAgent, 'vs-1')

      expect(mockGetById).toHaveBeenCalledWith(expect.anything(), 'vs-1')
      expect(mockGetVerifiedAuthorizationResponse).toHaveBeenCalledWith('vs-1')
      expect(result.sharedAttributes).toBeDefined()
      expect(result.sharedAttributes).toEqual({ name: 'John Doe', age: 30 })
    })

    test('should leave the status list reference of an sd-jwt out of the attributes, and keep exp and nbf', async () => {
      mockGetById.mockResolvedValue(makeSessionRecord({ state: OpenId4VcVerificationSessionState.ResponseVerified }))

      const status = { status_list: { idx: 7, uri: 'https://issuer.example/token-status-lists/list-1' } }
      mockGetVerifiedAuthorizationResponse.mockResolvedValue({
        presentationExchange: {
          presentations: [
            {
              claimFormat: 'dc+sd-jwt',
              header: { typ: 'dc+sd-jwt' },
              payload: { vct: 'https://example.com/vct', iss: 'did:key:z6Mk1234', status },
              prettyClaims: {
                vct: 'https://example.com/vct',
                cnf: {},
                iss: 'did:key:z6Mk1234',
                iat: 123456,
                nbf: 123456,
                exp: 223456,
                status,
                name: 'John Doe',
              },
            },
          ],
        },
      })

      const result = await service.getVerificationSession(tenantAgent, 'vs-1')

      expect(result.sharedAttributes).toEqual({ name: 'John Doe', nbf: 123456, exp: 223456 })
    })

    test('should extract attributes from jwt_vc_json presentation when state is ResponseVerified', async () => {
      mockGetById.mockResolvedValue(makeSessionRecord({ state: OpenId4VcVerificationSessionState.ResponseVerified }))

      mockGetVerifiedAuthorizationResponse.mockResolvedValue({
        presentationExchange: {
          presentations: [
            {
              jwt: { header: { typ: 'JWT' } },
              claimFormat: 'jwt_vp',
              presentation: {
                verifiableCredential: [
                  {
                    credentialSubject: {
                      claims: { name: 'Jane Doe', email: 'jane@example.com' },
                    },
                  },
                ],
              },
            },
          ],
        },
      })

      const result = await service.getVerificationSession(tenantAgent, 'vs-1')

      expect(mockGetById).toHaveBeenCalledWith(expect.anything(), 'vs-1')
      expect(mockGetVerifiedAuthorizationResponse).toHaveBeenCalledWith('vs-1')
      expect(result.sharedAttributes).toEqual({ name: 'Jane Doe', email: 'jane@example.com' })
    })

    test('should extract attributes from mdoc presentation when state is ResponseVerified', async () => {
      mockGetById.mockResolvedValue(makeSessionRecord({ state: OpenId4VcVerificationSessionState.ResponseVerified }))

      mockGetVerifiedAuthorizationResponse.mockResolvedValue({
        presentationExchange: {
          presentations: [
            {
              claimFormat: 'mso_mdoc',
              issuerClaims: {
                'org.iso.18013.5.1.mDL': {
                  'org.iso.18013.5.1': { given_name: 'Alice', family_name: 'Smith' },
                },
              },
            },
          ],
        },
      })

      const result = await service.getVerificationSession(tenantAgent, 'vs-1')

      expect(mockGetById).toHaveBeenCalledWith(expect.anything(), 'vs-1')
      expect(mockGetVerifiedAuthorizationResponse).toHaveBeenCalledWith('vs-1')
      expect(result.sharedAttributes).toEqual({ given_name: 'Alice', family_name: 'Smith' })
    })

    test('should extract attributes from dcql presentations when state is ResponseVerified', async () => {
      mockGetById.mockResolvedValue(makeSessionRecord({ state: OpenId4VcVerificationSessionState.ResponseVerified }))

      mockGetVerifiedAuthorizationResponse.mockResolvedValue({
        presentationExchange: undefined,
        dcql: {
          presentations: {
            credentialQuery1: [
              {
                claimFormat: 'dc+sd-jwt',
                header: { typ: 'vc+sd-jwt' },
                payload: { vct: 'https://example.com/vct', iss: 'did:key:z6Mk1234' },
                prettyClaims: {
                  vct: 'https://example.com/vct',
                  cnf: {},
                  iss: 'did:key:z6Mk1234',
                  iat: 123456,
                  degree: 'Bachelor',
                },
              },
            ],
          },
        },
      })

      const result = await service.getVerificationSession(tenantAgent, 'vs-1')

      expect(mockGetById).toHaveBeenCalledWith(expect.anything(), 'vs-1')
      expect(mockGetVerifiedAuthorizationResponse).toHaveBeenCalledWith('vs-1')
      expect(result.sharedAttributes).toEqual({ degree: 'Bachelor' })
    })

    test('should throw InternalServerErrorException when no presentations exist for ResponseVerified state', async () => {
      mockGetById.mockResolvedValue(makeSessionRecord({ state: OpenId4VcVerificationSessionState.ResponseVerified }))

      mockGetVerifiedAuthorizationResponse.mockResolvedValue({
        presentationExchange: undefined,
        dcql: undefined,
      })

      await expect(service.getVerificationSession(tenantAgent, 'vs-1')).rejects.toThrow(InternalServerErrorException)
      expect(mockGetById).toHaveBeenCalledWith(expect.anything(), 'vs-1')
      expect(mockGetVerifiedAuthorizationResponse).toHaveBeenCalledWith('vs-1')
    })
  })

  describe('getVerificationSession: presentedCredentials', () => {
    const sdJwtPresentation = (iss: string, vct: string, claims: Record<string, unknown>) => ({
      claimFormat: 'dc+sd-jwt',
      header: { typ: 'dc+sd-jwt' },
      payload: { iss, vct, cnf: {}, iat: 123456, _sd: ['digest'] },
      prettyClaims: { iss, vct, cnf: {}, iat: 123456, ...claims },
    })
    const jwtVcPresentation = (
      credentials: Array<{ issuerId: string; type: string[]; claims: Record<string, unknown> }>,
    ) => ({
      jwt: { header: { typ: 'JWT' } },
      claimFormat: 'jwt_vp',
      presentation: {
        verifiableCredential: credentials.map(({ issuerId, type, claims }) => ({
          claimFormat: 'jwt_vc',
          issuerId,
          type,
          credentialSubject: { claims },
        })),
      },
    })
    const mdocPresentation = {
      claimFormat: 'mso_mdoc',
      issuerClaims: {
        'org.iso.18013.5.1.mDL': { 'org.iso.18013.5.1': { given_name: 'Alice', family_name: 'Smith' } },
      },
    }

    const getVerified = async (verifiedAuthorizationResponse: Record<string, unknown>) => {
      mockGetById.mockResolvedValue(makeSessionRecord({ state: OpenId4VcVerificationSessionState.ResponseVerified }))
      mockGetVerifiedAuthorizationResponse.mockResolvedValue(verifiedAuthorizationResponse)
      const result = await service.getVerificationSession(tenantAgent, 'vs-1')
      // The attributes and the credentials come from one read of the verified response
      expect(mockGetVerifiedAuthorizationResponse).toHaveBeenCalledTimes(1)
      return result
    }

    test('an SD-JWT VC: issuer and vct from the signed payload, and the claim format', async () => {
      const result = await getVerified({
        presentationExchange: {
          presentations: [
            sdJwtPresentation('did:key:z6MkIssuer', 'https://example.com/GitHubContributor', {
              login: 'octocat',
              // Differ from the payload, so that the test shows which one is read
              iss: 'did:key:z6MkNotTheSigner',
              vct: 'https://example.com/Lookalike',
            }),
          ],
        },
      })

      expect(result.presentedCredentials).toEqual([
        { format: 'dc+sd-jwt', issuer: 'did:key:z6MkIssuer', vct: 'https://example.com/GitHubContributor' },
      ])
      expect(result.sharedAttributes).toEqual({ login: 'octocat' })
    })

    test('a W3C JWT VP without a typ header', async () => {
      const presentation = {
        ...jwtVcPresentation([
          { issuerId: 'did:key:z6MkIssuerA', type: ['VerifiableCredential', 'Membership'], claims: { member: 'yes' } },
        ]),
        jwt: { header: {} },
      }

      const result = await getVerified({ presentationExchange: { presentations: [presentation] } })

      expect(result.presentedCredentials).toEqual([
        { format: 'jwt_vc', issuer: 'did:key:z6MkIssuerA', types: ['VerifiableCredential', 'Membership'] },
      ])
      expect(result.sharedAttributes).toEqual({ member: 'yes' })
    })

    test('a W3C JWT VP with two credentials: one entry per credential, with issuer and types', async () => {
      const result = await getVerified({
        presentationExchange: {
          presentations: [
            jwtVcPresentation([
              {
                issuerId: 'did:key:z6MkIssuerA',
                type: ['VerifiableCredential', 'Membership'],
                claims: { member: 'yes' },
              },
              {
                issuerId: 'did:web:issuer-b.example',
                type: ['VerifiableCredential', 'Employment'],
                claims: { employer: 'ACME' },
              },
            ]),
          ],
        },
      })

      expect(result.presentedCredentials).toEqual([
        { format: 'jwt_vc', issuer: 'did:key:z6MkIssuerA', types: ['VerifiableCredential', 'Membership'] },
        { format: 'jwt_vc', issuer: 'did:web:issuer-b.example', types: ['VerifiableCredential', 'Employment'] },
      ])
      // Unchanged: the first credential's claims
      expect(result.sharedAttributes).toEqual({ member: 'yes' })
    })

    test('an mdoc: docType and claim format, no issuer', async () => {
      const result = await getVerified({ presentationExchange: { presentations: [mdocPresentation] } })

      expect(result.presentedCredentials).toEqual([{ format: 'mso_mdoc', docType: 'org.iso.18013.5.1.mDL' }])
      expect(result.sharedAttributes).toEqual({ given_name: 'Alice', family_name: 'Smith' })
    })

    test('DCQL with two query ids: every presentation of every query, in order, with its query id', async () => {
      const result = await getVerified({
        presentationExchange: undefined,
        dcql: {
          presentations: {
            contributor: [
              sdJwtPresentation('did:key:z6MkIssuer', 'https://example.com/GitHubContributor', { login: 'octocat' }),
              sdJwtPresentation('did:key:z6MkOther', 'https://example.com/GitHubContributor', { login: 'hubot' }),
            ],
            licence: [mdocPresentation],
          },
        },
      })

      expect(result.presentedCredentials).toEqual([
        {
          credentialQueryId: 'contributor',
          format: 'dc+sd-jwt',
          issuer: 'did:key:z6MkIssuer',
          vct: 'https://example.com/GitHubContributor',
        },
        {
          credentialQueryId: 'contributor',
          format: 'dc+sd-jwt',
          issuer: 'did:key:z6MkOther',
          vct: 'https://example.com/GitHubContributor',
        },
        { credentialQueryId: 'licence', format: 'mso_mdoc', docType: 'org.iso.18013.5.1.mDL' },
      ])
      // Unchanged: the attributes of the first query's first presentation only
      expect(result.sharedAttributes).toEqual({ login: 'octocat' })
    })

    test('Presentation Exchange: every presentation, in order, without a query id', async () => {
      const result = await getVerified({
        presentationExchange: {
          presentations: [
            sdJwtPresentation('did:key:z6MkIssuer', 'https://example.com/GitHubContributor', { login: 'octocat' }),
            mdocPresentation,
          ],
        },
      })

      expect(result.presentedCredentials).toEqual([
        { format: 'dc+sd-jwt', issuer: 'did:key:z6MkIssuer', vct: 'https://example.com/GitHubContributor' },
        { format: 'mso_mdoc', docType: 'org.iso.18013.5.1.mDL' },
      ])
      expect(result.sharedAttributes).toEqual({ login: 'octocat' })
    })

    test('a presentation of another format is skipped, not thrown', async () => {
      const result = await getVerified({
        presentationExchange: {
          presentations: [
            { claimFormat: 'ldp_vp', presentation: {} },
            sdJwtPresentation('did:key:z6MkIssuer', 'https://example.com/GitHubContributor', { login: 'octocat' }),
          ],
        },
      })

      expect(result.presentedCredentials).toEqual([
        { format: 'dc+sd-jwt', issuer: 'did:key:z6MkIssuer', vct: 'https://example.com/GitHubContributor' },
      ])
      // As before: no attributes from a first presentation of another format
      expect(result.sharedAttributes).toBeUndefined()
    })
  })

  describe('deleteVerificationSession', () => {
    test('should delete a verification session by id', async () => {
      mockDeleteById.mockResolvedValue(undefined)

      await service.deleteVerificationSession(tenantAgent, 'vs-1')

      expect(mockDeleteById).toHaveBeenCalledWith(expect.anything(), 'vs-1')
    })
  })

  describe('createRequest', () => {
    test('should create an authorization request successfully', async () => {
      const req = {
        publicVerifierId: 'verifier-1',
        requestSigner: { did: 'did:key:z6Mk1234' },
        presentationExchange: {
          definition: {
            id: 'def-1',
            input_descriptors: [],
          },
        },
      } as any

      vi.mocked(tenantAgent.dids.resolve).mockResolvedValue(
        didResolutionResultStub({
          didDocument: {
            verificationMethod: [{ id: 'did:key:z6Mk1234#z6Mk1234' }],
            assertionMethod: ['did:key:z6Mk1234#z6Mk1234'],
            authentication: ['did:key:z6Mk1234#z6Mk1234'],
          },
        }),
      )

      mockCreateAuthorizationRequest.mockResolvedValue({
        authorizationRequest: 'openid://?request_uri=https://example.com/auth',
        verificationSession: makeSessionRecord(),
      })

      const result = await service.createRequest(tenantAgent, req)

      // The document comes from the ledger, uncached
      expect(tenantAgent.dids.resolve).toHaveBeenCalledWith('did:key:z6Mk1234', {
        useCache: false,
        useLocalCreatedDidRecord: false,
      })
      expect(mockCreateAuthorizationRequest).toHaveBeenCalledWith(expect.objectContaining({ verifierId: 'verifier-1' }))
      expect(result.authorizationRequest).toBe('openid://?request_uri=https://example.com/auth')
      expect(result.verificationSession.publicVerifierId).toBe('verifier-1')
    })

    test('signs the request with the key named by requestSigner.keyId, if it is an authentication key', async () => {
      const did = 'did:key:z6Mk1234'
      vi.mocked(tenantAgent.dids.resolve).mockResolvedValue(
        didResolutionResultStub({
          didDocument: {
            id: did,
            verificationMethod: [{ id: `${did}#a` }, { id: `${did}#b` }, { id: `${did}#c` }],
            authentication: ['#a', '#b'],
            assertionMethod: ['#c'],
          },
        }),
      )
      mockCreateAuthorizationRequest.mockResolvedValue({
        authorizationRequest: 'openid://?request_uri=https://example.com/auth',
        verificationSession: makeSessionRecord(),
      })
      const createRequest = (keyId: string) =>
        service.createRequest(tenantAgent, {
          publicVerifierId: 'verifier-1',
          requestSigner: { did, keyId },
          presentationExchange: { definition: { id: 'def-1', input_descriptors: [] } },
        } as any)

      await createRequest('#b')
      expect(mockCreateAuthorizationRequest).toHaveBeenCalledWith(
        expect.objectContaining({ requestSigner: { method: 'did', didUrl: `${did}#b` } }),
      )

      // #c is not an authentication key
      await expect(createRequest('#c')).rejects.toThrow(`DID ${did} has no key #c for signing requests`)
    })

    test.each([
      ['', undefined],
      [' #a', '#a'],
    ])(
      'rejects a request signer DID whose authentication keys the wallet cannot sign with (422 naming key%s and the reason)',
      async (key, keyId) => {
        const did = 'did:key:z6Mk1234'
        vi.mocked(tenantAgent.dids.resolve).mockResolvedValue(
          didResolutionResultStub({
            didDocument: { id: did, verificationMethod: [{ id: `${did}#a` }], authentication: ['#a'] },
          }),
        )
        vi.mocked(selectSigningKey).mockResolvedValueOnce({ unusable: 'this wallet holds no key for it' })

        const request = service.createRequest(tenantAgent, {
          publicVerifierId: 'verifier-1',
          requestSigner: { did, keyId },
          presentationExchange: { definition: { id: 'def-1', input_descriptors: [] } },
        } as any)

        await expect(request).rejects.toThrow(UnprocessableEntityException)
        await expect(request).rejects.toThrow(
          `DID ${did} has no key${key} this wallet can sign requests with: this wallet holds no key for it`,
        )
        expect(mockCreateAuthorizationRequest).not.toHaveBeenCalled()
      },
    )

    test('should throw UnprocessableEntityException when DID cannot be resolved', async () => {
      const req = {
        publicVerifierId: 'verifier-1',
        requestSigner: { did: 'did:key:z6MkBad' },
        presentationExchange: {
          definition: {
            id: 'def-1',
            input_descriptors: [],
          },
        },
      } as any

      vi.mocked(tenantAgent.dids.resolve).mockResolvedValue(didResolutionResultStub({ didDocument: null }))

      await expect(service.createRequest(tenantAgent, req)).rejects.toThrow(UnprocessableEntityException)
      expect(tenantAgent.dids.resolve).toHaveBeenCalledWith('did:key:z6MkBad')
    })

    test.each([
      ['deactivated on its ledger (did:indybesu keeps its keys)', { deactivated: true }, undefined],
      ['deactivated by the wallet', {}, () => true],
    ])('rejects a request signer DID %s with 422', async (_, didDocumentMetadata, getTag) => {
      const did = 'did:indybesu:testnet:0x2c7536E3605D9C16a7a3D7b1898e529396a65c23'
      vi.mocked(tenantAgent.dids.resolve).mockResolvedValue(
        didResolutionResultStub({
          didDocument: { id: did, verificationMethod: [{ id: `${did}#KEY-1` }] },
          didDocumentMetadata,
        }),
      )
      if (getTag) {
        vi.mocked(tenantAgent.dids.getCreatedDids).mockResolvedValue([didRecordStub({ did, getTag })])
      }

      const request = service.createRequest(tenantAgent, {
        publicVerifierId: 'verifier-1',
        requestSigner: { did },
        presentationExchange: { definition: { id: 'def-1', input_descriptors: [] } },
      } as any)

      await expect(request).rejects.toThrow(UnprocessableEntityException)
      await expect(request).rejects.toThrow(`DID is deactivated: ${did}`)
      expect(mockCreateAuthorizationRequest).not.toHaveBeenCalled()
    })

    test('rejects a request signer DID deactivated outside the service, served locally with empty metadata', async () => {
      const did = 'did:indy:bcovrin:test:Th7MpTaRZVRYnPiabds81Y'
      // Credo serves a created did:indy from the wallet record with empty metadata; only the ledger shows deactivation
      vi.mocked(tenantAgent.dids.resolve).mockImplementation((_did, options) =>
        Promise.resolve(
          didResolutionResultStub({
            didDocument: { id: did, verificationMethod: [{ id: `${did}#verkey` }] },
            didDocumentMetadata: options?.useLocalCreatedDidRecord === false ? { deactivated: true } : {},
          }),
        ),
      )

      const request = service.createRequest(tenantAgent, {
        publicVerifierId: 'verifier-1',
        requestSigner: { did },
        presentationExchange: { definition: { id: 'def-1', input_descriptors: [] } },
      } as any)

      await expect(request).rejects.toThrow(`DID is deactivated: ${did}`)
      expect(mockCreateAuthorizationRequest).not.toHaveBeenCalled()
    })

    test('should throw UnprocessableEntityException when DID document has no verification methods', async () => {
      const req = {
        publicVerifierId: 'verifier-1',
        requestSigner: { did: 'did:key:z6MkEmpty' },
        presentationExchange: {
          definition: {
            id: 'def-1',
            input_descriptors: [],
          },
        },
      } as any

      vi.mocked(tenantAgent.dids.resolve).mockResolvedValue(
        didResolutionResultStub({ didDocument: { verificationMethod: [] } }),
      )

      await expect(service.createRequest(tenantAgent, req)).rejects.toThrow(UnprocessableEntityException)
      // The document comes from the ledger, uncached
      expect(tenantAgent.dids.resolve).toHaveBeenCalledWith('did:key:z6MkEmpty', {
        useCache: false,
        useLocalCreatedDidRecord: false,
      })
    })

    test('should throw UnprocessableEntityException when both presentationExchange and dcql are missing', async () => {
      const req = {
        publicVerifierId: 'verifier-1',
        requestSigner: { did: 'did:key:z6MkMissing' },
      } as any

      await expect(service.createRequest(tenantAgent, req)).rejects.toThrow(UnprocessableEntityException)
      expect(tenantAgent.dids.resolve).not.toHaveBeenCalled()
      expect(mockCreateAuthorizationRequest).not.toHaveBeenCalled()
    })

    test('should use version v1 when dcql is provided and version is not specified', async () => {
      const req = {
        publicVerifierId: 'verifier-1',
        requestSigner: { did: 'did:key:z6Mk1234' },
        dcql: { query: {} },
      } as any

      vi.mocked(tenantAgent.dids.resolve).mockResolvedValue(
        didResolutionResultStub({
          didDocument: {
            verificationMethod: [{ id: 'did:key:z6Mk1234#z6Mk1234' }],
            assertionMethod: ['did:key:z6Mk1234#z6Mk1234'],
            authentication: ['did:key:z6Mk1234#z6Mk1234'],
          },
        }),
      )

      mockCreateAuthorizationRequest.mockResolvedValue({
        authorizationRequest: 'openid://?request_uri=https://example.com/auth',
        verificationSession: makeSessionRecord(),
      })

      await service.createRequest(tenantAgent, req)

      // The document comes from the ledger, uncached
      expect(tenantAgent.dids.resolve).toHaveBeenCalledWith('did:key:z6Mk1234', {
        useCache: false,
        useLocalCreatedDidRecord: false,
      })
      expect(mockCreateAuthorizationRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          version: 'v1',
        }),
      )
    })

    test('should use version v1.draft21 when presentationExchange is provided and version is not specified', async () => {
      const req = {
        publicVerifierId: 'verifier-1',
        requestSigner: { did: 'did:key:z6Mk1234' },
        presentationExchange: {
          definition: {
            id: 'def-1',
            input_descriptors: [],
          },
        },
      } as any

      vi.mocked(tenantAgent.dids.resolve).mockResolvedValue(
        didResolutionResultStub({
          didDocument: {
            verificationMethod: [{ id: 'did:key:z6Mk1234#z6Mk1234' }],
            assertionMethod: ['did:key:z6Mk1234#z6Mk1234'],
            authentication: ['did:key:z6Mk1234#z6Mk1234'],
          },
        }),
      )

      mockCreateAuthorizationRequest.mockResolvedValue({
        authorizationRequest: 'openid://?request_uri=https://example.com/auth',
        verificationSession: makeSessionRecord(),
      })

      await service.createRequest(tenantAgent, req)

      expect(mockCreateAuthorizationRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          version: 'v1.draft21',
        }),
      )
    })

    test('should respect explicitly provided version when creating authorization request', async () => {
      const req = {
        publicVerifierId: 'verifier-1',
        requestSigner: { did: 'did:key:z6Mk1234' },
        presentationExchange: {
          definition: {
            id: 'def-1',
            input_descriptors: [],
          },
        },
        version: 'v1.draft24',
      } as any

      vi.mocked(tenantAgent.dids.resolve).mockResolvedValue(
        didResolutionResultStub({
          didDocument: {
            verificationMethod: [{ id: 'did:key:z6Mk1234#z6Mk1234' }],
            assertionMethod: ['did:key:z6Mk1234#z6Mk1234'],
            authentication: ['did:key:z6Mk1234#z6Mk1234'],
          },
        }),
      )

      mockCreateAuthorizationRequest.mockResolvedValue({
        authorizationRequest: 'openid://?request_uri=https://example.com/auth',
        verificationSession: makeSessionRecord(),
      })

      await service.createRequest(tenantAgent, req)

      expect(mockCreateAuthorizationRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          version: 'v1.draft24',
        }),
      )
    })

    test('should create an unsigned DCQL request for the DC API flow without resolving a DID', async () => {
      const dcql = { query: { credentials: [{ id: 'requested-credential', format: 'mso_mdoc' }] } }
      const req = {
        publicVerifierId: 'verifier-1',
        responseMode: 'dc_api',
        expectedOrigins: ['https://verifier.example.com'],
        version: 'v1',
        dcql,
      } as any

      mockCreateAuthorizationRequest.mockResolvedValue({
        authorizationRequest: 'openid4vp://?...',
        authorizationRequestObject: { response_mode: 'dc_api', nonce: 'abc' },
        verificationSession: makeSessionRecord(),
      })

      const result = await service.createRequest(tenantAgent, req)

      expect(tenantAgent.dids.resolve).not.toHaveBeenCalled()
      expect(mockCreateAuthorizationRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          requestSigner: { method: 'none' },
          responseMode: 'dc_api',
          version: 'v1',
          expectedOrigins: undefined,
          presentationExchange: undefined,
          dcql,
        }),
      )
      expect(result.authorizationRequestObject).toEqual({ response_mode: 'dc_api', nonce: 'abc' })
    })

    test('an explicit method "none" leaves a DC API request unsigned', async () => {
      mockCreateAuthorizationRequest.mockResolvedValue({
        authorizationRequest: 'openid4vp://?...',
        authorizationRequestObject: { response_mode: 'dc_api.jwt' },
        verificationSession: makeSessionRecord(),
      })

      await service.createRequest(tenantAgent, {
        publicVerifierId: 'verifier-1',
        requestSigner: { method: 'none' },
        responseMode: 'dc_api.jwt',
        dcql: { query: { credentials: [{ id: 'requested-credential', format: 'mso_mdoc' }] } },
      } as any)

      expect(mockCreateAuthorizationRequest).toHaveBeenCalledWith(
        expect.objectContaining({ requestSigner: { method: 'none' }, responseMode: 'dc_api.jwt' }),
      )
    })

    test.each([undefined, 'direct_post', 'direct_post.jwt'])(
      'refuses method "none" with response mode %s and says where an unsigned request is allowed',
      async (responseMode) => {
        const req = {
          publicVerifierId: 'verifier-1',
          requestSigner: { method: 'none' },
          responseMode,
          dcql: { query: { credentials: [{ id: 'requested-credential', format: 'mso_mdoc' }] } },
        } as any

        await expect(service.createRequest(tenantAgent, req)).rejects.toThrow(UnprocessableEntityException)
        await expect(service.createRequest(tenantAgent, req)).rejects.toThrow(
          'requestSigner.method "none" (an unsigned request) is allowed only with the dc_api and dc_api.jwt response modes',
        )
        expect(mockCreateAuthorizationRequest).not.toHaveBeenCalled()
      },
    )

    test('should sign the DC API request with the verifier DID and embed origins when a requestSigner is given', async () => {
      const dcql = { query: { credentials: [{ id: 'requested-credential', format: 'mso_mdoc' }] } }
      const req = {
        publicVerifierId: 'verifier-1',
        requestSigner: { did: 'did:key:z6Mk1234' },
        responseMode: 'dc_api',
        expectedOrigins: ['https://verifier.example.com'],
        version: 'v1',
        dcql,
      } as any

      vi.mocked(tenantAgent.dids.resolve).mockResolvedValue(
        didResolutionResultStub({
          didDocument: {
            verificationMethod: [{ id: 'did:key:z6Mk1234#z6Mk1234' }],
            assertionMethod: ['did:key:z6Mk1234#z6Mk1234'],
            authentication: ['did:key:z6Mk1234#z6Mk1234'],
          },
        }),
      )

      mockCreateAuthorizationRequest.mockResolvedValue({
        authorizationRequest: 'openid4vp://?...',
        authorizationRequestObject: { request: 'eyJ.signed.jar' },
        verificationSession: makeSessionRecord(),
      })

      await service.createRequest(tenantAgent, req)

      // The document comes from the ledger, uncached
      expect(tenantAgent.dids.resolve).toHaveBeenCalledWith('did:key:z6Mk1234', {
        useCache: false,
        useLocalCreatedDidRecord: false,
      })
      expect(mockCreateAuthorizationRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          requestSigner: { method: 'did', didUrl: 'did:key:z6Mk1234#z6Mk1234' },
          responseMode: 'dc_api',
          version: 'v1',
          expectedOrigins: ['https://verifier.example.com'],
          presentationExchange: undefined,
          dcql,
        }),
      )
    })

    test('should sign a DC API request with an x5c signer (default x509_hash prefix)', async () => {
      const certificate = { marker: 'leaf-cert' }
      mockLoadSigningCertificate.mockResolvedValue(certificate)

      const dcql = { query: { credentials: [{ id: 'requested-credential', format: 'mso_mdoc' }] } }
      const req = {
        publicVerifierId: 'verifier-1',
        requestSigner: { method: 'x5c' },
        responseMode: 'dc_api',
        expectedOrigins: ['https://verifier.example.com'],
        version: 'v1',
        dcql,
      } as any

      mockCreateAuthorizationRequest.mockResolvedValue({
        authorizationRequest: 'openid4vp://?...',
        authorizationRequestObject: { request: 'eyJ.signed.jar' },
        verificationSession: makeSessionRecord(),
      })

      await service.createRequest(tenantAgent, req)

      expect(mockLoadSigningCertificate).toHaveBeenCalledWith(expect.anything(), {
        clientIdPrefix: 'x509_hash',
        certificateId: undefined,
      })
      expect(tenantAgent.dids.resolve).not.toHaveBeenCalled()
      expect(mockCreateAuthorizationRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          requestSigner: { method: 'x5c', x5c: [certificate], clientIdPrefix: 'x509_hash' },
          expectedOrigins: ['https://verifier.example.com'],
        }),
      )
    })

    test('should honor an explicit clientIdPrefix and certificateId for x5c signing', async () => {
      const certificate = { marker: 'leaf-cert' }
      mockLoadSigningCertificate.mockResolvedValue(certificate)

      const req = {
        publicVerifierId: 'verifier-1',
        requestSigner: { method: 'x5c', clientIdPrefix: 'x509_san_dns', certificateId: 'cert-9' },
        responseMode: 'dc_api',
        expectedOrigins: ['https://verifier.example.com'],
        version: 'v1',
        dcql: { query: {} },
      } as any

      mockCreateAuthorizationRequest.mockResolvedValue({
        authorizationRequest: 'openid4vp://?...',
        authorizationRequestObject: {},
        verificationSession: makeSessionRecord(),
      })

      await service.createRequest(tenantAgent, req)

      expect(mockLoadSigningCertificate).toHaveBeenCalledWith(expect.anything(), {
        clientIdPrefix: 'x509_san_dns',
        certificateId: 'cert-9',
      })
      expect(mockCreateAuthorizationRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          requestSigner: { method: 'x5c', x5c: [certificate], clientIdPrefix: 'x509_san_dns' },
        }),
      )
      expect(mockGetSigner).not.toHaveBeenCalled()
    })

    test('should use the own prefix of a signer named by certificateId alone', async () => {
      const certificate = { marker: 'leaf-cert' }
      mockLoadSigningCertificate.mockResolvedValue(certificate)
      mockGetSigner.mockResolvedValue({ id: 'cert-9', clientIdPrefix: 'x509_san_dns' })

      const req = {
        publicVerifierId: 'verifier-1',
        requestSigner: { method: 'x5c', certificateId: 'cert-9' },
        responseMode: 'dc_api',
        expectedOrigins: ['https://verifier.example.com'],
        version: 'v1',
        dcql: { query: {} },
      } as any

      mockCreateAuthorizationRequest.mockResolvedValue({
        authorizationRequest: 'openid4vp://?...',
        authorizationRequestObject: {},
        verificationSession: makeSessionRecord(),
      })

      await service.createRequest(tenantAgent, req)

      expect(mockGetSigner).toHaveBeenCalledWith(expect.anything(), 'cert-9')
      expect(mockLoadSigningCertificate).toHaveBeenCalledWith(expect.anything(), {
        clientIdPrefix: 'x509_san_dns',
        certificateId: 'cert-9',
      })
      expect(mockCreateAuthorizationRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          requestSigner: { method: 'x5c', x5c: [certificate], clientIdPrefix: 'x509_san_dns' },
        }),
      )
    })

    test('should not return authorizationRequestObject for a non-DC API request', async () => {
      const req = {
        publicVerifierId: 'verifier-1',
        requestSigner: { did: 'did:key:z6Mk1234' },
        presentationExchange: { definition: { id: 'def-1', input_descriptors: [] } },
      } as any

      vi.mocked(tenantAgent.dids.resolve).mockResolvedValue(
        didResolutionResultStub({
          didDocument: {
            verificationMethod: [{ id: 'did:key:z6Mk1234#z6Mk1234' }],
            assertionMethod: ['did:key:z6Mk1234#z6Mk1234'],
            authentication: ['did:key:z6Mk1234#z6Mk1234'],
          },
        }),
      )

      mockCreateAuthorizationRequest.mockResolvedValue({
        authorizationRequest: 'openid://?request_uri=https://example.com/auth',
        authorizationRequestObject: { response_mode: 'dc_api' },
        verificationSession: makeSessionRecord(),
      })

      const result = await service.createRequest(tenantAgent, req)

      expect(result.authorizationRequestObject).toBeUndefined()
    })
  })

  describe('verifyDcApiResponse', () => {
    test('should verify the response and return the shared attributes when verified', async () => {
      mockVerifyAuthorizationResponse.mockResolvedValue({
        verificationSession: makeSessionRecord({ state: OpenId4VcVerificationSessionState.ResponseVerified }),
      })

      mockGetVerifiedAuthorizationResponse.mockResolvedValue({
        presentationExchange: {
          presentations: [
            {
              claimFormat: 'dc+sd-jwt',
              header: { typ: 'vc+sd-jwt' },
              payload: { vct: 'https://example.com/vct', iss: 'did:key:z6Mk1234' },
              prettyClaims: {
                vct: 'https://example.com/vct',
                cnf: {},
                iss: 'did:key:z6Mk1234',
                iat: 123456,
                status: { status_list: { idx: 7, uri: 'https://issuer.example/token-status-lists/list-1' } },
                age_over_18: true,
              },
            },
          ],
        },
      })

      const result = await service.verifyDcApiResponse(
        tenantAgent,
        'vs-1',
        { vp_token: 'tok' },
        'https://verifier.example.com',
      )

      expect(mockVerifyAuthorizationResponse).toHaveBeenCalledWith({
        verificationSessionId: 'vs-1',
        authorizationResponse: { vp_token: 'tok' },
        origin: 'https://verifier.example.com',
      })
      expect(mockGetVerifiedAuthorizationResponse).toHaveBeenCalledTimes(1)
      expect(mockGetVerifiedAuthorizationResponse).toHaveBeenCalledWith('vs-1')
      expect(result.state).toBe(OpenId4VcVerificationSessionState.ResponseVerified)
      expect(result.sharedAttributes).toEqual({ age_over_18: true })
      expect(result.presentedCredentials).toEqual([
        { format: 'dc+sd-jwt', issuer: 'did:key:z6Mk1234', vct: 'https://example.com/vct' },
      ])
    })

    test('should not resolve attributes when the response is not yet verified', async () => {
      mockVerifyAuthorizationResponse.mockResolvedValue({
        verificationSession: makeSessionRecord({ state: OpenId4VcVerificationSessionState.RequestCreated }),
      })

      const result = await service.verifyDcApiResponse(
        tenantAgent,
        'vs-1',
        { vp_token: 'tok' },
        'https://verifier.example.com',
      )

      expect(mockGetVerifiedAuthorizationResponse).not.toHaveBeenCalled()
      expect(result.sharedAttributes).toBeUndefined()
      expect(result.presentedCredentials).toBeUndefined()
    })
  })
})
