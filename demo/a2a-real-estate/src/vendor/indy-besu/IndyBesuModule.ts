import { AgentContext, DependencyManager, Module } from '@credo-ts/core'

import { LedgerClient } from 'indybesu-vdr'

import { IndyBesuModuleConfig, IndyBesuModuleConfigOptions } from './IndyBesuModuleConfig'
import { DidRegistry } from './ledger'

export class IndyBesuModule implements Module {
  public readonly config: IndyBesuModuleConfig

  public constructor(options: IndyBesuModuleConfigOptions) {
    this.config = new IndyBesuModuleConfig(options)
  }

  public register(dependencyManager: DependencyManager) {
    const client = new LedgerClient(this.config.chainId, this.config.nodeAddress, [DidRegistry.config], undefined, undefined)

    dependencyManager.registerInstance(IndyBesuModuleConfig, this.config)
    dependencyManager.registerInstance(LedgerClient, client)
    // An instance, not a singleton: tsx emits no decorator metadata, so the container could not inject the client
    dependencyManager.registerInstance(DidRegistry, new DidRegistry(client))
  }

  public async initialize(agentContext: AgentContext): Promise<void> {
    const client = agentContext.dependencyManager.resolve(LedgerClient)

    await client.ping()
  }
}
