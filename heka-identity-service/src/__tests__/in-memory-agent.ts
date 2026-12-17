import { randomUUID } from 'node:crypto'

import { AskarModule, AskarMultiWalletDatabaseScheme } from '@credo-ts/askar'
import { Agent as CredoAgent, ConsoleLogger, InitConfig, LogLevel, ModulesMap } from '@credo-ts/core'
import { agentDependencies } from '@credo-ts/node'
import { NativeAskar } from '@openwallet-foundation/askar-nodejs'

import { Agent } from 'common/agent'

/**
 * A real Credo agent on an in-memory Askar store, for tests that need real keys, certificates and records.
 * It stands in for the root agent; `agencyConfig` holds only the fields of the agent config the code under test
 * reads, `modules` the Credo modules it needs beside the store, and `initConfig` what it needs in the agent's own
 * configuration. Shut it down after the tests (`agent.shutdown()`).
 */
export async function startInMemoryAgent(
  agencyConfig: Record<string, unknown> = {},
  modules: ModulesMap = {},
  initConfig: InitConfig = {},
): Promise<Agent> {
  const agent = new CredoAgent({
    config: { logger: new ConsoleLogger(LogLevel.Off), ...initConfig },
    dependencies: agentDependencies,
    modules: {
      ...modules,
      askar: new AskarModule({
        askar: NativeAskar.instance,
        // As in the service: a tenant is a profile of this store, which a store in memory needs to keep it
        multiWalletDatabaseScheme: AskarMultiWalletDatabaseScheme.ProfilePerWallet,
        store: {
          id: `test-${randomUUID()}`,
          key: 'test-store-key',
          // Askar's default key derivation costs about a second per store
          keyDerivationMethod: 'kdf:argon2i:int',
          database: { type: 'sqlite', config: { inMemory: true } },
        },
      }),
    },
  })
  await agent.initialize()
  return Object.assign(agent, { agencyConfig }) as unknown as Agent
}
