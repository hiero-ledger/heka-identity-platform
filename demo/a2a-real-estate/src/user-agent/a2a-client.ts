/**
 * The user's agent as an A2A 1.x client of a seller agent.
 *
 * The OID4VP In-Task Authorization extension must be declared on every message call (the
 * `A2A-Extensions` header): a seller agent that needs an authorization refuses a client that did
 * not declare it, rather than asking for a presentation it could never get.
 */

import { AgentCard } from '@a2a-js/sdk'
import {
  BeforeArgs,
  CallInterceptor,
  Client,
  ClientFactory,
  ClientFactoryOptions,
  JsonRpcTransportFactory,
  ServiceParameters,
  withA2AExtensions,
} from '@a2a-js/sdk/client'

import { IN_TASK_OID4VP_EXTENSION_URI } from '../shared/oid4vp-extension'

/** What a negotiation needs from an A2A client: the SDK's, or a stand-in in tests. */
export type A2ANegotiationClient = Pick<Client, 'sendMessageStream' | 'cancelTask'>

class InTaskAuthExtensionInterceptor implements CallInterceptor {
  public async before(args: BeforeArgs): Promise<void> {
    const method = args.input?.method
    if (method !== 'sendMessage' && method !== 'sendMessageStream') return
    args.options ??= {}
    args.options.serviceParameters = ServiceParameters.createFrom(
      args.options.serviceParameters,
      withA2AExtensions(IN_TASK_OID4VP_EXTENSION_URI)
    )
  }

  public async after(): Promise<void> {
    return
  }
}

/**
 * A JSON-RPC client for the agent a card describes. The card is the one the caller verified: the
 * client connects to the URL in those bytes, never to a card fetched again.
 */
export async function a2aClient(card: AgentCard): Promise<Client> {
  const factory = new ClientFactory(
    ClientFactoryOptions.createFrom(ClientFactoryOptions.default, {
      transports: [new JsonRpcTransportFactory()],
      clientConfig: { interceptors: [new InTaskAuthExtensionInterceptor()] },
    })
  )
  return factory.createFromAgentCard(card)
}
