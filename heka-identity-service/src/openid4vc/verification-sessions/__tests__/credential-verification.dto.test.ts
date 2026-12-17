import { plainToInstance } from 'class-transformer'
import { validate } from 'class-validator'

import {
  OpenId4VcVerificationSessionCreateRequestDto,
  RequestSignerDto,
  VerificationSessionVersion,
} from '../dto/credential-verification.dto'

describe('OpenId4VcVerificationSessionCreateRequestDto', () => {
  test('accepts valid version values', async () => {
    for (const version of Object.values(VerificationSessionVersion)) {
      const dto = plainToInstance(OpenId4VcVerificationSessionCreateRequestDto, {
        publicVerifierId: 'verifier-1',
        requestSigner: {
          method: 'did',
          did: 'did:key:z6MkValid',
        },
        presentationExchange: {
          definition: {
            id: 'def-1',
            input_descriptors: [],
          },
        },
        version,
      })

      const errors = await validate(dto)
      expect(errors).toHaveLength(0)
    }
  })

  test('rejects unknown version value', async () => {
    const dto = plainToInstance(OpenId4VcVerificationSessionCreateRequestDto, {
      publicVerifierId: 'verifier-1',
      requestSigner: {
        method: 'did',
        did: 'did:key:z6MkValid',
      },
      presentationExchange: {
        definition: {
          id: 'def-1',
          input_descriptors: [],
        },
      },
      version: 'v2',
    })

    const errors = await validate(dto)

    expect(errors.length).toBeGreaterThan(0)
    expect(errors[0]?.constraints?.isEnum).toBeDefined()
  })
})

describe('RequestSignerDto', () => {
  const validateSigner = (signer: object) => validate(plainToInstance(RequestSignerDto, signer))

  test.each([
    ['a DID', { method: 'did', did: 'did:key:z6MkValid', keyId: '#key-1' }],
    ['an X.509 signer', { method: 'x5c', clientIdPrefix: 'x509_san_dns', certificateId: 'signer-1' }],
    ['the default X.509 signer', { method: 'x5c' }],
    ['no signer', { method: 'none' }],
  ])('accepts %s', async (_label, signer) => {
    expect(await validateSigner(signer)).toHaveLength(0)
  })

  test('refuses method "none" together with a did: an unsigned request has no signer', async () => {
    const errors = await validateSigner({ method: 'none', did: 'did:key:z6MkValid' })

    expect(errors.map((error) => error.property)).toEqual(['method'])
    expect(errors[0].constraints).toEqual({
      isNotNoneWithDid: 'method "none" asks for an unsigned request and cannot be combined with a did',
    })
  })

  test('requires a did for method "did"', async () => {
    const errors = await validateSigner({ method: 'did' })

    expect(errors.map((error) => error.property)).toEqual(['did'])
  })

  test('refuses an unknown method', async () => {
    const errors = await validateSigner({ method: 'jwk' })

    expect(errors.map((error) => error.property)).toEqual(['method'])
  })
})
