/**
 * What a seller publishes, built from its parts: the agent card, the listings, the catalog entry
 * and its signed trust manifest. Pure: the keys, the registration presentation and the clock are
 * passed in, so a test can build a publication and verify it with the engine.
 *
 * The order is fixed by what signs what: the entry pins the card's digest; the registration is
 * presented for the entry's identifier and that digest; the manifest pins the presentation's
 * digest and the listings extension, and the seller signs the manifest.
 */

import { jcsDigest, sha256Digest } from '../core/digest'
import { Ed25519Signer } from '../core/jws'
import { LISTINGS_EXTENSION, REGISTRATION_ATTESTATION_TYPE } from '../core/profiles'
import { signTrustManifest } from '../core/trust-manifest'
import { AiCatalog, AiCatalogEntry } from '../core/types'
import { REGISTRAR, Seller, cardUrl, entryIdentifier, listingsUrl, registrationUrl } from '../shared/cast'
import { ListingsDocument, ListingsExtension } from '../shared/listings'
import { sellerAgentCard } from '../shared/seller-card'

/** The JSON a file is published as; its exact bytes are what digests cover. */
export const published = (value: unknown) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8')

export function cardBytes(seller: Seller, agentUrl?: string): Buffer {
  return published(sellerAgentCard(seller, agentUrl))
}

export function listingsDocument(seller: Seller, updatedAt: Date): ListingsDocument {
  return { seller: seller.name, updatedAt: updatedAt.toISOString(), listings: seller.listings }
}

/** The catalog entry before the seller's manifest: everything the manifest's subject repeats is here. */
export function unsignedEntry(seller: Seller, did: string, card: Buffer, updatedAt: Date): AiCatalogEntry {
  const listings: ListingsExtension = { url: listingsUrl(seller) }
  return {
    identifier: entryIdentifier(seller),
    displayName: `${seller.name} sales agent`,
    description: `Sells houses listed by ${seller.name} and negotiates their price.`,
    type: 'application/a2a-agent-card+json',
    url: cardUrl(seller),
    digest: sha256Digest(card),
    version: '1.0.0',
    updatedAt: updatedAt.toISOString(),
    tags: seller.tags,
    capabilities: ['house-listings', 'price-negotiation'],
    representativeQueries: ['find a house for sale', 'two-storey houses for sale', 'negotiate the price of a house'],
    // Display metadata, outside what the manifest signs; who the seller is comes from the manifest.
    publisher: { identifier: did, displayName: seller.legalName, identityType: 'did' },
    extensions: { [LISTINGS_EXTENSION]: listings },
  }
}

/** The audience and nonce the seller presents its registration with: this entry, this release of the card. */
export function registrationPresentationTarget(entry: AiCatalogEntry): { audience: string; nonce: string } {
  if (!entry.digest) throw new Error(`${entry.identifier} has no digest to present the registration for`)
  return { audience: entry.identifier, nonce: entry.digest }
}

/** The entry with the seller's signed manifest: the release, the listings URL and the registration presentation. */
export async function signedEntry(options: {
  entry: AiCatalogEntry
  seller: Seller
  did: string
  kid: string
  /** The registration presentation, as published. */
  presentation: Buffer
  issuedAt: Date
  sign: Ed25519Signer
}): Promise<AiCatalogEntry> {
  const { entry, seller, did, kid, presentation, issuedAt, sign } = options
  const extensions = entry.extensions ?? {}
  const manifest = await signTrustManifest(
    {
      contributor: did,
      subject: {
        identifier: entry.identifier,
        type: entry.type,
        digest: entry.digest,
        version: entry.version,
        extensionDigests: { [LISTINGS_EXTENSION]: jcsDigest(extensions[LISTINGS_EXTENSION]) },
      },
      attestations: [
        {
          type: REGISTRATION_ATTESTATION_TYPE,
          uri: registrationUrl(seller),
          digest: sha256Digest(presentation),
          size: presentation.length,
          description: `${REGISTRAR.credentialName}, issued by ${REGISTRAR.name} and presented by ${seller.name}`,
        },
      ],
    },
    { kid, issuedAt, sign }
  )
  return { ...entry, trustManifests: [manifest] }
}

export function catalogDocument(entries: AiCatalogEntry[]): AiCatalog {
  return { specVersion: '0.9', entries }
}
