/**
 * Resource cards published by the demo publishers.
 *
 * These are the artifacts an ARD entry's `url` dereferences to. The entry's `digest` pins their
 * bytes, and the publisher's signed manifest repeats it, so a card cannot be swapped afterwards.
 */

import { AiCatalog, AiCatalogEntry } from '../core/types'
import { DemoResource, cardUrl, entryIdentifier } from '../shared/demo-config'

export const IN_TASK_OID4VP_EXTENSION_URI =
  'https://github.com/DSRCorporation/a2a-oid4vp-in-task-auth-extension/tree/main/v1'

export function buildAgentCard(resource: DemoResource, agentUrl: string) {
  return {
    name: resource.displayName,
    description: resource.description,
    url: agentUrl,
    provider: { organization: resource.operator.legalName, url: `https://${resource.domain}` },
    version: '1.0.0',
    protocolVersion: '1.0',
    capabilities: {
      streaming: true,
      pushNotifications: false,
      stateTransitionHistory: false,
      extensions: [
        {
          uri: IN_TASK_OID4VP_EXTENSION_URI,
          description:
            'Requires an OpenID for Verifiable Presentations (OID4VP) authorization for sensitive task steps',
          required: false,
          params: { oid4vpVersions: ['1.0'] },
        },
      ],
    },
    defaultInputModes: ['text'],
    defaultOutputModes: ['text'],
    skills: [
      {
        id: 'invoice-reconciliation',
        name: 'Supplier invoice reconciliation',
        description: 'Reconciles supplier invoices and prepares a payment export.',
        tags: resource.tags,
        examples: resource.representativeQueries,
        inputModes: ['text'],
        outputModes: ['text'],
      },
    ],
    supportsAuthenticatedExtendedCard: false,
  }
}

export function buildCard(resource: DemoResource, agentUrl: string) {
  return buildAgentCard(resource, agentUrl)
}

/**
 * The catalog entry of a published agent: AI Catalog 0.9 with ARD's discovery terms, and the
 * digest of the card bytes as served, which a signed manifest's subject repeats.
 */
export function buildCatalogEntry(resource: DemoResource, cardDigest: string): AiCatalogEntry {
  return {
    identifier: entryIdentifier(resource),
    displayName: resource.displayName,
    type: resource.mediaType,
    url: cardUrl(resource),
    digest: cardDigest,
    version: '1.0.0',
    description: resource.description,
    tags: resource.tags,
    capabilities: resource.capabilities,
    representativeQueries: resource.representativeQueries,
  }
}

export function buildCatalog(entries: AiCatalogEntry[]): AiCatalog {
  return { specVersion: '0.9', entries }
}
