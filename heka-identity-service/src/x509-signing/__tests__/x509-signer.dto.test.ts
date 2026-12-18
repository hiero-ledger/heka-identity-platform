import 'reflect-metadata'

import { plainToInstance } from 'class-transformer'
import { validate } from 'class-validator'

import { ProvisionX509SignerDto, RotateX509SignerDto, X509SignerDto } from '../dto/x509-signer.dto'

const validateWith = async (dto: typeof ProvisionX509SignerDto | typeof RotateX509SignerDto, body: object) =>
  validate(plainToInstance(dto, body), { whitelist: true })

describe.each([
  ['ProvisionX509SignerDto', ProvisionX509SignerDto],
  ['RotateX509SignerDto', RotateX509SignerDto],
])('%s.validityDays', (_name, dto) => {
  test.each([0, -5, 1.5, 365 * 10 + 1, 'a year'])('rejects %p', async (validityDays) => {
    const errors = await validateWith(dto, { validityDays })
    expect(errors.map((error) => error.property)).toEqual(['validityDays'])
  })

  test.each([1, 365, 365 * 10])('accepts %p', async (validityDays) => {
    expect(await validateWith(dto, { validityDays })).toHaveLength(0)
  })

  test('is optional', async () => {
    expect(await validateWith(dto, {})).toHaveLength(0)
  })
})

describe('ProvisionX509SignerDto', () => {
  test.each(['x509_hash', 'x509_san_dns'])('accepts clientIdPrefix %s', async (clientIdPrefix) => {
    expect(await validateWith(ProvisionX509SignerDto, { clientIdPrefix, makeDefault: true })).toHaveLength(0)
  })

  // The service chooses the subject and the SAN, and a signer has no DID
  test.each([
    ['commonName', 'Acme Verifier'],
    ['sanDnsName', 'verifier.example.com'],
    ['alsoCreateDid', true],
  ])('refuses %s, as the API does for any unknown property', async (property, value) => {
    const errors = await validate(plainToInstance(ProvisionX509SignerDto, { [property]: value }), {
      whitelist: true,
      forbidNonWhitelisted: true,
    })
    expect(errors.map((error) => error.property)).toEqual([property])
  })
})

describe('X509SignerDto.fromSigner', () => {
  test('returns the certificate and its state, and no key id or stored field beyond them', () => {
    const dto = X509SignerDto.fromSigner({
      id: 'rec-1',
      purpose: 'request-signing',
      clientIdPrefix: 'x509_hash',
      keyId: 'kms-1',
      certificateBase64: 'BASE64_CERT',
      fingerprint: 'abcd1234',
      isDefault: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      notAfter: '2000-01-01T00:00:00.000Z',
      // whatever else a stored record holds stays out of the response
      ...{ did: 'did:jwk:old', commonName: 'Acme Verifier', sanDnsName: 'verifier.example.com' },
    })

    expect(Object.keys(dto).sort()).toEqual([
      'certificateBase64',
      'clientIdPrefix',
      'createdAt',
      'expired',
      'expiresInDays',
      'fingerprint',
      'id',
      'isDefault',
      'notAfter',
    ])
    expect(dto.expired).toBe(true)
  })
})
