/**
 * A seller agent's A2A Agent Card. The seed publishes it on the seller's site, where the catalog
 * entry pins its bytes by digest and the seller's manifest signs that digest; the seller agent
 * serves the same card. What the user's agent connects to is the published, verified card.
 */

import { A2A_PROTOCOL_VERSION, AgentCard } from '@a2a-js/sdk'

import { agentUrl, Seller, sellerOrigin } from './cast'
import { IN_TASK_OID4VP_EXTENSION_URI, InTaskOpenId4VpExtension } from './oid4vp-extension'

export function sellerAgentCard(seller: Seller, url: string = agentUrl(seller)): AgentCard {
  return {
    name: `${seller.name} sales agent`,
    description: `Sells the houses ${seller.name} lists and negotiates their price with buyers' agents.`,
    supportedInterfaces: [{ protocolBinding: 'JSONRPC', protocolVersion: A2A_PROTOCOL_VERSION, url, tenant: '' }],
    provider: { organization: seller.legalName, url: sellerOrigin(seller) },
    version: '1.0.0',
    capabilities: {
      streaming: true,
      pushNotifications: false,
      extendedAgentCard: false,
      extensions: [
        {
          uri: IN_TASK_OID4VP_EXTENSION_URI,
          description: "Price negotiation requires an OID4VP presentation of the buyer's mortgage pre-approval",
          required: false,
          params: { oid4vpVersions: ['1.0'] },
        } satisfies InTaskOpenId4VpExtension,
      ],
    },
    defaultInputModes: ['text'],
    defaultOutputModes: ['text'],
    skills: [
      {
        id: 'price-negotiation',
        name: 'House price negotiation',
        description: `Negotiates the price of a house listed by ${seller.name}, once the buyer shows a mortgage pre-approval.`,
        tags: ['real-estate', 'negotiation'],
        examples: ['Negotiate the price of listing mh-101, target 150,000 USD'],
        inputModes: ['text'],
        outputModes: ['text'],
        securityRequirements: [],
      },
    ],
    securitySchemes: {},
    securityRequirements: [],
    signatures: [],
  }
}
