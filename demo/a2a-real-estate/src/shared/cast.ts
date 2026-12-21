/**
 * The demo's cast, in one place: the seed, the publisher sites, the registry, the seller agents
 * and the user's agent all read it, so a rename never drifts between a catalog, a credential and
 * the chat.
 *
 * Domains are reserved `.example` names (RFC 2606). They resolve nowhere: the demo's own fetch
 * maps them to the local publisher sites (src/shared/sites-fetch.ts).
 */

import { Listing } from './listings'

export const REGISTRAR = {
  name: 'Real Estate Registry',
  credentialName: 'Registered Real Estate Seller',
  /** Heka issuer configuration of the registration credential. */
  configurationId: 'RegisteredRealEstateSeller',
} as const

export const BANK = {
  name: 'Harbor Bank',
  credentialName: 'Mortgage Pre-Approval',
  configurationId: 'MortgagePreApproval',
} as const

/** `vct` of the bank's credential; the buyer holds it in Heka Wallet. */
export const MORTGAGE_VCT = 'urn:heka:real-estate:mortgage-pre-approval:v1'

export type SellerKey = 'mapleHomes' | 'riversideRealty' | 'cityLofts' | 'sunsetEstates'

export interface Seller {
  key: SellerKey
  /** The Heka party whose wallet verifies this seller agent's presentation requests. */
  party: 'seller-one' | 'seller-two' | 'seller-three' | 'seller-four'
  name: string
  legalName: string
  domain: string
  registrationNumber: string
  registeredSince: string
  /** Local port of this seller's A2A agent. */
  agentPort: number
  /** The registrar suspends this seller's registration after issuing it. */
  suspended?: boolean
  tags: string[]
  /** How the seller describes its agent in its catalog entry, in its own words: what a registry searches. */
  agentDescription: string
  representativeQueries: string[]
  listings: Listing[]
}

const house = (
  id: string,
  title: string,
  address: string,
  floorAreas: number[],
  askingPrice: number,
  description: string
): Listing => ({ id, title, address, floorAreas, askingPrice, currency: 'USD', description })

export const SELLERS: Seller[] = [
  {
    key: 'mapleHomes',
    party: 'seller-one',
    name: 'Maple Homes',
    legalName: 'Maple Homes Ltd',
    domain: 'maple-homes.example',
    registrationNumber: 'RE-2026-0142',
    registeredSince: '2019-04-01',
    agentPort: 10003,
    tags: ['real-estate', 'houses'],
    agentDescription: 'Sells family houses listed by Maple Homes and negotiates their price.',
    representativeQueries: [
      'find a house for sale',
      'family houses for sale with a garden',
      'negotiate the price of a house',
    ],
    listings: [
      house(
        'mh-101',
        'Two-storey family house',
        '12 Linden Lane',
        [82, 78],
        189_000,
        'Four bedrooms, a fenced garden and a garage.'
      ),
      house(
        'mh-102',
        'Brick house with garden',
        '7 Orchard Road',
        [90, 85],
        199_000,
        'Renovated in 2022, with a large garden and a terrace.'
      ),
      house('mh-103', 'Single-storey bungalow', '3 Birch Close', [120], 145_000, 'Step-free, on a quiet street.'),
    ],
  },
  {
    key: 'riversideRealty',
    party: 'seller-two',
    name: 'Riverside Realty',
    legalName: 'Riverside Realty LLC',
    domain: 'riverside-realty.example',
    registrationNumber: 'RE-2026-0217',
    registeredSince: '2016-09-15',
    agentPort: 10004,
    tags: ['real-estate', 'houses'],
    agentDescription: 'Sells townhouses and homes by the river listed by Riverside Realty, and negotiates their price.',
    representativeQueries: ['townhouse for sale', 'homes near the river', 'negotiate a house price'],
    listings: [
      house(
        'rr-201',
        'Corner townhouse',
        '21 Mill Street',
        [80, 80],
        182_000,
        'End of terrace, two floors of equal size, a small yard.'
      ),
      house(
        'rr-202',
        'House with an attic floor',
        '5 Ferry Road',
        [85, 48],
        155_000,
        'A converted attic as the upper floor.'
      ),
      house(
        'rr-203',
        'Riverside villa',
        '1 Willow Bank',
        [140, 120],
        420_000,
        'River views, a boathouse and a large plot.'
      ),
    ],
  },
  {
    key: 'cityLofts',
    party: 'seller-three',
    name: 'City Lofts',
    legalName: 'City Lofts Inc.',
    domain: 'city-lofts.example',
    registrationNumber: 'RE-2026-0388',
    registeredSince: '2021-02-10',
    agentPort: 10005,
    tags: ['real-estate', 'apartments'],
    agentDescription: 'Sells lofts and apartments in the city centre listed by City Lofts, and negotiates their price.',
    representativeQueries: ['loft apartment for sale', 'studio near the station', 'negotiate an apartment price'],
    listings: [
      house(
        'cl-301',
        'Loft apartment',
        '40 Foundry Square, unit 6',
        [95],
        160_000,
        'Open plan, high ceilings, a lift.'
      ),
      house('cl-302', 'Studio apartment', '40 Foundry Square, unit 2', [48], 110_000, 'Compact, close to the station.'),
    ],
  },
  {
    key: 'sunsetEstates',
    party: 'seller-four',
    name: 'Sunset Estates',
    legalName: 'Sunset Estates Ltd',
    domain: 'sunset-estates.example',
    registrationNumber: 'RE-2026-0459',
    registeredSince: '2018-06-20',
    agentPort: 10006,
    suspended: true,
    tags: ['real-estate', 'houses'],
    agentDescription: 'Sells hillside homes with a view listed by Sunset Estates, and negotiates their price.',
    representativeQueries: ['house with a view for sale', 'hillside homes', 'negotiate the price of a house'],
    listings: [
      house('se-401', 'Hillside house', '9 Summit Drive', [85, 80], 179_000, 'Two floors with views over the valley.'),
    ],
  },
]

export function sellerByKey(key: SellerKey): Seller {
  const seller = SELLERS.find((candidate) => candidate.key === key)
  if (!seller) throw new Error(`unknown seller ${key}`)
  return seller
}

export const sellerOrigin = (seller: Seller) => `https://${seller.domain}`
export const entryIdentifier = (seller: Seller) => `urn:air:${seller.domain}:house-sales:agent`
export const cardUrl = (seller: Seller) => `${sellerOrigin(seller)}/.well-known/agent-card.json`
export const registrationUrl = (seller: Seller) => `${sellerOrigin(seller)}/.well-known/attestations/registration.vp`
export const listingsUrl = (seller: Seller) => `${sellerOrigin(seller)}/listings.json`

/** The A2A endpoint of a seller's agent, as its card names it. */
export function agentUrl(seller: Seller, env: NodeJS.ProcessEnv = process.env): string {
  const host = env.SELLER_AGENT_HOST ?? 'localhost'
  return `http://${host}:${seller.agentPort}/`
}
