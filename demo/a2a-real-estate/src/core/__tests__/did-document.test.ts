import { TypedArrayEncoder } from '@credo-ts/core'
import { describe, expect, it } from 'vitest'

import {
  assertionKey,
  decodeBase58,
  didMethod,
  ed25519PublicKey,
  isAssertionKey,
  linkedDomainOrigins,
} from '../did-document'
import { DID, KID, didDocument, ed25519Key } from './helpers'

describe('didMethod', () => {
  it('reads the method of a bare DID', () => {
    expect(didMethod('did:hedera:testnet:z6MkSellerOne_0.0.1001')).toBe('hedera')
    expect(didMethod('did:indybesu:testnet:0x5f9c1e8b2a7d4c3e6f1a0b9c8d7e6f5a4b3c2d1e')).toBe('indybesu')
  })

  it('refuses DID URLs and other URIs', () => {
    expect(didMethod(`${DID}#publisher-key`)).toBeUndefined()
    expect(didMethod(`${DID}/path`)).toBeUndefined()
    expect(didMethod('https://seller-one.example')).toBeUndefined()
    expect(didMethod('did:Hedera:testnet:x')).toBeUndefined()
  })
})

describe('Ed25519 keys', () => {
  it('decodes base58 as Credo encodes it, leading zero bytes included', () => {
    for (const bytes of [Uint8Array.from([0, 0, 1, 2, 255]), Uint8Array.from(Buffer.alloc(32, 7)), new Uint8Array()]) {
      expect(decodeBase58(TypedArrayEncoder.toBase58(bytes))).toEqual(bytes)
    }
    expect(() => decodeBase58('0OIl')).toThrow('not base58')
  })

  it('reads the key in the encodings DID methods use', () => {
    const key = ed25519Key()
    const base = { id: KID, controller: DID }
    expect(
      ed25519PublicKey({ ...base, type: 'Ed25519VerificationKey2020', publicKeyMultibase: key.multibase })
    ).toEqual(key.publicKey)
    expect(ed25519PublicKey({ ...base, type: 'Multikey', publicKeyMultibase: key.multibase })).toEqual(key.publicKey)
    expect(
      ed25519PublicKey({
        ...base,
        type: 'Ed25519VerificationKey2018',
        publicKeyBase58: TypedArrayEncoder.toBase58(key.publicKey),
      })
    ).toEqual(key.publicKey)
    expect(ed25519PublicKey({ ...base, type: 'JsonWebKey2020', publicKeyJwk: key.jwk })).toEqual(key.publicKey)
  })

  it('refuses other key types, a JWK with private material, and multibase without the Ed25519 prefix', () => {
    const key = ed25519Key()
    const base = { id: KID, controller: DID }
    expect(() =>
      ed25519PublicKey({ ...base, type: 'EcdsaSecp256k1VerificationKey2019', publicKeyMultibase: key.multibase })
    ).toThrow()
    expect(() =>
      ed25519PublicKey({ ...base, type: 'JsonWebKey2020', publicKeyJwk: { ...key.jwk, d: 'secret' } })
    ).toThrow('private')
    const noPrefix = `z${TypedArrayEncoder.toBase58(key.publicKey)}`
    expect(() =>
      ed25519PublicKey({ ...base, type: 'Ed25519VerificationKey2020', publicKeyMultibase: noPrefix })
    ).toThrow()
  })
})

describe('assertionKey', () => {
  it('selects the key a kid names under assertionMethod, referenced or embedded, absolute or relative', () => {
    const key = ed25519Key()
    expect(assertionKey(didDocument(key), DID, KID)).toEqual(key.publicKey)

    const method = {
      id: '#publisher-key',
      type: 'Ed25519VerificationKey2020',
      controller: DID,
      publicKeyMultibase: key.multibase,
    }
    expect(assertionKey(didDocument(key, { assertionMethod: [method] }), DID, KID)).toEqual(key.publicKey)
    expect(
      assertionKey(didDocument(key, { verificationMethod: [method], assertionMethod: ['#publisher-key'] }), DID, KID)
    ).toEqual(key.publicKey)
  })

  it('refuses a key that is only declared, only for authentication, or controlled by another DID', () => {
    const key = ed25519Key()
    expect(() => assertionKey(didDocument(key, { assertionMethod: [] }), DID, KID)).toThrow('not an assertionMethod')
    const foreign = {
      id: KID,
      type: 'Ed25519VerificationKey2020',
      controller: 'did:hedera:testnet:z6MkOther_0.0.9',
      publicKeyMultibase: key.multibase,
    }
    expect(() => assertionKey(didDocument(key, { assertionMethod: [foreign] }), DID, KID)).toThrow('controlled by')
  })

  it('refuses a kid that is not a DID URL of the DID', () => {
    const key = ed25519Key()
    for (const kid of [
      DID,
      `${DID}#`,
      'did:hedera:testnet:z6MkOther_0.0.9#publisher-key',
      '#publisher-key',
      undefined,
    ]) {
      expect(() => assertionKey(didDocument(key), DID, kid)).toThrow('is not a key of')
    }
  })

  it('refuses one id that stands for two different keys', () => {
    const key = ed25519Key()
    const other = {
      id: KID,
      type: 'Ed25519VerificationKey2020',
      controller: DID,
      publicKeyMultibase: ed25519Key().multibase,
    }
    expect(() => assertionKey(didDocument(key, { assertionMethod: [KID, other] }), DID, KID)).toThrow(
      'more than one key'
    )
  })

  it('tells whether a raw key is one of the DID’s assertion keys', () => {
    const key = ed25519Key()
    expect(isAssertionKey(didDocument(key), DID, key.publicKey)).toBe(true)
    expect(isAssertionKey(didDocument(key), DID, ed25519Key().publicKey)).toBe(false)
  })
})

describe('linkedDomainOrigins', () => {
  it('reads string and origins endpoints of LinkedDomains services only', () => {
    const key = ed25519Key()
    const document = didDocument(key, {
      service: [
        { id: '#a', type: 'LinkedDomains', serviceEndpoint: 'https://a.example' },
        { id: '#b', type: ['LinkedDomains'], serviceEndpoint: { origins: ['https://b.example', 7] } },
        { id: '#c', type: 'DIDCommMessaging', serviceEndpoint: 'https://c.example' },
      ],
    })
    expect(linkedDomainOrigins(document)).toEqual(['https://a.example', 'https://b.example'])
  })

  it('reads nothing from a malformed document instead of throwing', () => {
    expect(linkedDomainOrigins({ id: DID, service: 'nope' as never })).toEqual([])
  })
})
