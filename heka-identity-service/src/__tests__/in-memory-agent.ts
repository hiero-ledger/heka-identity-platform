import { randomUUID } from 'node:crypto'

import { AskarModule } from '@credo-ts/askar'
import { Agent as CredoAgent, ConsoleLogger, LogLevel, ModulesMap } from '@credo-ts/core'
import { agentDependencies } from '@credo-ts/node'
import { NativeAskar } from '@openwallet-foundation/askar-nodejs'

import { Agent } from 'common/agent'

/**
 * A real Credo agent on an in-memory Askar store, for tests that need real keys, certificates and records.
 * It stands in for the root agent; `agencyConfig` holds only the fields of the agent config the code under test
 * reads, and `modules` the Credo modules it needs beside the store. Shut it down after the tests (`agent.shutdown()`).
 */
export async function startInMemoryAgent(
  agencyConfig: Record<string, unknown> = {},
  modules: ModulesMap = {},
): Promise<Agent> {
  const agent = new CredoAgent({
    config: { logger: new ConsoleLogger(LogLevel.Off) },
    dependencies: agentDependencies,
    modules: {
      ...modules,
      askar: new AskarModule({
        askar: NativeAskar.instance,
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
