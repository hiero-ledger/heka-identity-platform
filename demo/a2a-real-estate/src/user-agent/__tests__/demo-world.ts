/**
 * The demo's world for the chat session: the four sellers of the cast, published with the seed's
 * own functions and real Ed25519 keys, a registry that searches them, and verifier options under
 * which the real engine verifies them. Only the SD-JWT checks are stand-ins (Credo's, tested in
 * src/shared/__tests__/credential-verifier.test.ts): every registration verifies, and the
 * suspended seller's status entry is revoked.
 */

import { vi } from 'vitest'

import { didDocument, ed25519Key, fetchFrom } from '../../core/__tests__/helpers'
import { DidDocumentJson } from '../../core/did-document'
import { createDomainLinkageCredential, didConfiguration } from '../../core/domain-linkage'
import { DID_CONFIGURATION_PATH, LISTINGS_EXTENSION, REGISTRATION_VCT } from '../../core/profiles'
import { AiCatalogEntry } from '../../core/types'
import { VerifierOptions } from '../../core/verify'
import { search } from '../../registry/search'
import {
  cardBytes,
  catalogDocument,
  listingsDocument,
  published,
  registrationPresentationTarget,
  signedEntry,
  unsignedEntry,
} from '../../seed/publication'
import { cardUrl, listingsUrl, registrationUrl, Seller, sellerOrigin, SELLERS } from '../../shared/cast'
import { fetchPublisherEntries } from '../../shared/publisher-catalog'
import { A2A_AGENT_CARD_TYPE } from '../registry-client'

export const NOW = new Date('2026-12-20T12:00:00Z')
export const REGISTRAR_DID = 'did:indybesu:testnet:0x00000000000000000000000000000000000000aa'
export const REGISTRY = 'http://registry.test/'

export interface Site {
  seller: Seller
  did: string
  kid: string
  card: Buffer
  entry: AiCatalogEntry
  /** The registration presentation as served; the engine trims it before verifying. */
  presentation: string
  document: DidDocumentJson
  target: { audience: string; nonce: string }
}

export interface DemoWorld {
  sites: Site[]
  /** Served bytes by URL; a test may change what a URL serves. */
  files: Record<string, string | Buffer>
  fetchFn: typeof fetch
  site(key: Seller['key']): Site
}

export async function demoWorld(): Promise<DemoWorld> {
  const files: Record<string, string | Buffer> = {}
  const sites: Site[] = []
  for (const [index, seller] of SELLERS.entries()) {
    const key = ed25519Key()
    const did = `did:indybesu:testnet:0x${(index + 1).toString(16).padStart(40, '0')}`
    const kid = `${did}#publisher-key`
    const card = cardBytes(seller, `http://localhost:${seller.agentPort}/`)
    const unsigned = unsignedEntry(seller, did, card, NOW)
    const target = registrationPresentationTarget(unsigned)
    const presentation = `eyJ.registration-${seller.key}.sig~eyJ.kb.sig`
    const entry = await signedEntry({
      entry: unsigned,
      seller,
      did,
      kid,
      presentation: Buffer.from(presentation),
      issuedAt: NOW,
      sign: key.sign,
    })
    const linkage = await createDomainLinkageCredential({
      did,
      kid,
      origin: sellerOrigin(seller),
      notBefore: NOW,
      expires: new Date(NOW.getTime() + 86_400_000),
      sign: key.sign,
    })
    const catalog = published(catalogDocument([entry]))
    Object.assign(files, {
      [`${sellerOrigin(seller)}/.well-known/ai-catalog.json`]: catalog,
      [`${sellerOrigin(seller)}/.well-known/ard.json`]: catalog,
      [`${sellerOrigin(seller)}${DID_CONFIGURATION_PATH}`]: published(didConfiguration([linkage])),
      [cardUrl(seller)]: card,
      [registrationUrl(seller)]: presentation,
      [listingsUrl(seller)]: published(listingsDocument(seller, NOW)),
    })
    const document = didDocument(key, {
      id: did,
      verificationMethod: [
        { id: kid, type: 'Ed25519VerificationKey2020', controller: did, publicKeyMultibase: key.multibase },
      ],
      assertionMethod: [kid],
      service: [{ id: `${did}#linked-domains`, type: 'LinkedDomains', serviceEndpoint: sellerOrigin(seller) }],
    })
    sites.push({ seller, did, kid, card, entry, presentation, document, target })
  }

  const site = (key: Seller['key']) => sites.find((candidate) => candidate.seller.key === key) as Site
  return { sites, files, fetchFn: fetchFrom(files), site }
}

/** The registry stand-in's own search over what the sellers publish now. */
export function registrySearch(world: DemoWorld) {
  return vi.fn(async (text: string) => {
    const crawled = await Promise.all(world.sites.map((s) => fetchPublisherEntries(s.seller.domain, world.fetchFn)))
    const index = crawled.flatMap(({ entries }) => entries)
    return search(index, { query: { text, filter: { type: [A2A_AGENT_CARD_TYPE] } } }, REGISTRY).results
  })
}

/** Options under which the demo's sellers verify: the registrar is trusted, the suspended registration revoked. */
export function verifierOptions(world: DemoWorld): VerifierOptions {
  const byPresentation = (compact: string) => world.sites.find((s) => s.presentation === compact)
  return {
    trustedIssuers: [REGISTRAR_DID],
    requiredExtensions: [LISTINGS_EXTENSION],
    now: () => NOW,
    fetchFn: world.fetchFn,
    resolveDid: async (did) => {
      const found = world.sites.find((s) => s.did === did)
      if (!found) throw new Error('notFound')
      return { didDocument: found.document }
    },
    verifyPresentation: async (compact) => {
      const found = byPresentation(compact)
      if (!found) return { valid: false, error: 'not a registration presentation' }
      return {
        valid: true,
        claims: {
          vct: REGISTRATION_VCT,
          iss: REGISTRAR_DID,
          sub: found.did,
          legal_name: found.seller.legalName,
          registration_number: found.seller.registrationNumber,
          cnf: { kid: found.kid },
          status: {
            status_list: { idx: world.sites.indexOf(found), uri: 'http://localhost:3100/token-status-lists/1' },
          },
        },
        keyBinding: { aud: found.target.audience, nonce: found.target.nonce },
      }
    },
    checkStatus: async (compact) => byPresentation(compact)?.seller.suspended === true,
  }
}
