/**
 * The name of the run's ledger, from `CHAIN_NETWORK`. Kept apart from src/shared/ledger.ts, which
 * loads the ledger clients, so the sites and the seed state can name their folder without them.
 *
 * The default is the local Indy Besu node: it costs nothing and writes nothing to a public ledger.
 * Hedera testnet is chosen explicitly, with an operator account of one's own.
 */
export const DEFAULT_CHAIN_NETWORK = 'indybesu'

export function chainNetworkName(env: NodeJS.ProcessEnv = process.env): string {
  return env.CHAIN_NETWORK || DEFAULT_CHAIN_NETWORK
}
