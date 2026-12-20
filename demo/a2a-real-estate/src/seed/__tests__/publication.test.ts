/**
 * What the seed publishes passes the engine: a seller's site, built with the seed's own functions
 * and a real Ed25519 key, verifies end to end. Only the SD-JWT checks are stubbed (they are Credo's,
 * tested in src/shared/__tests__/credential-verifier.test.ts).
 */

import { describe, expect, it } from 'vitest'

import { didDocument, ed25519Key, fetchFrom } from '../../core/__tests__/helpers'
import { sha256Digest } from '../../core/digest'
import { createDomainLinkageCredential, didConfiguration } from '../../core/domain-linkage'
import { DID_CONFIGURATION_PATH, LISTINGS_EXTENSION, REGISTRATION_VCT } from '../../core/profiles'
import { Verdict } from '../../core/types'
import { verifyEntry } from '../../core/verify'
import { cardUrl, entryIdentifier, listingsUrl, registrationUrl, sellerByKey, sellerOrigin } from '../../shared/cast'
import { fetchPublisherEntries } from '../../shared/publisher-catalog'
import {
  cardBytes,
  catalogDocument,
  listingsDocument,
  published,
  registrationPresentationTarget,
  signedEntry,
  unsignedEntry,
} from '../publication'

const NOW = new Date('2026-12-20T12:00:00Z')
const REGISTRAR_DID = 'did:indybesu:testnet:0x8d841CfAcb6E139CD5b2bb23b75d2752b2118136'
const seller = sellerByKey('mapleHomes')
const DID = 'did:indybesu:testnet:0x392ece000287462046b94D3EE2F77E130Db471d5'
const KID = `${DID}#publisher-key`

async function site() {
  const key = ed25519Key()
  const card = cardBytes(seller, 'http://localhost:10003/')
  const entry = unsignedEntry(seller, DID, card, NOW)
  const target = registrationPresentationTarget(entry)
  // Stands in for the Credo presentation: opaque bytes whose digest the manifest pins.
  const presentation = Buffer.from(`eyJ.registration.sig~eyJ.kb-for-${target.audience}.sig`)
  const signed = await signedEntry({ entry, seller, did: DID, kid: KID, presentation, issuedAt: NOW, sign: key.sign })
  const linkage = await createDomainLinkageCredential({
    did: DID,
    kid: KID,
    origin: sellerOrigin(seller),
    notBefore: NOW,
    expires: new Date(NOW.getTime() + 86_400_000),
    sign: key.sign,
  })
  const catalog = published(catalogDocument([signed]))
  const files = {
    [`${sellerOrigin(seller)}/.well-known/ai-catalog.json`]: catalog,
    [`${sellerOrigin(seller)}/.well-known/ard.json`]: catalog,
    [`${sellerOrigin(seller)}${DID_CONFIGURATION_PATH}`]: published(didConfiguration([linkage])),
    [cardUrl(seller)]: card,
    [registrationUrl(seller)]: presentation,
    [listingsUrl(seller)]: published(listingsDocument(seller, NOW)),
  }
  const document = didDocument(key, {
    id: DID,
    verificationMethod: [
      { id: KID, type: 'Ed25519VerificationKey2020', controller: DID, publicKeyMultibase: key.multibase },
    ],
    assertionMethod: [KID],
    service: [{ id: `${DID}#linked-domains`, type: 'LinkedDomains', serviceEndpoint: sellerOrigin(seller) }],
  })
  return { card, entry, signed, target, files, document }
}

describe('a seller publication', () => {
  it('verifies end to end when read back from the publisher', async () => {
    const { files, document, target, card } = await site()
    const fetchFn = fetchFrom(files)
    const { entries, unreadable } = await fetchPublisherEntries(seller.domain, fetchFn)
    expect(unreadable).toEqual([])
    expect(entries).toHaveLength(1)

    const result = await verifyEntry(entries[0], {
      trustedIssuers: [REGISTRAR_DID],
      requiredExtensions: [LISTINGS_EXTENSION],
      now: () => NOW,
      fetchFn,
      resolveDid: async () => ({ didDocument: document }),
      verifyPresentation: async () => ({
        valid: true,
        claims: {
          vct: REGISTRATION_VCT,
          iss: REGISTRAR_DID,
          sub: DID,
          legal_name: seller.legalName,
          registration_number: seller.registrationNumber,
          cnf: { kid: KID },
          status: { status_list: { idx: 0, uri: 'http://localhost:3100/token-status-lists/1' } },
        },
        keyBinding: { aud: target.audience, nonce: target.nonce },
      }),
      checkStatus: async () => false,
    })

    expect(result.evidence.failureDetail).toBeUndefined()
    expect(result.verdict).toBe(Verdict.Verified)
    expect(result.card).toEqual(JSON.parse(card.toString()))
    expect(result.authenticatedExtensions).toEqual({ [LISTINGS_EXTENSION]: { url: listingsUrl(seller) } })
  })

  it('presents the registration for this entry and this release of the card', async () => {
    const { entry, target, card } = await site()
    expect(target).toEqual({ audience: entryIdentifier(seller), nonce: sha256Digest(card) })
    expect(entry.digest).toBe(sha256Digest(card))
  })

  it('publishes ARD discovery terms and the 1.x card with the extension, at the cast URLs', async () => {
    const { signed, card } = await site()
    expect(signed).toMatchObject({
      identifier: 'urn:air:maple-homes.example:house-sales:agent',
      type: 'application/a2a-agent-card+json',
      url: 'https://maple-homes.example/.well-known/agent-card.json',
      version: '1.0.0',
      updatedAt: NOW.toISOString(),
    })
    expect(signed.representativeQueries?.length).toBeGreaterThanOrEqual(2)
    expect(signed.trustManifests?.[0].attestations?.[0].uri).toBe(registrationUrl(seller))

    const parsed = JSON.parse(card.toString())
    expect(parsed.supportedInterfaces[0]).toMatchObject({ protocolBinding: 'JSONRPC', url: 'http://localhost:10003/' })
    expect(parsed.capabilities.extensions[0].uri).toBe(
      'https://github.com/a2aproject/experimental-ext-oid4vp-auth/tree/main/v1'
    )
    expect(card.toString().endsWith('}\n')).toBe(true)
  })
})
