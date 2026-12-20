/**
 * The ledger the demo's public DIDs live on, chosen per run with `CHAIN_NETWORK` (the variable and
 * values of the fintech demo):
 *
 * - `indybesu` (default): `did:indybesu` on a local single-node Indy Besu network (the `indy-besu`
 *   service of this demo's Compose file), through the copy of the Identity Service's module in
 *   src/vendor.
 * - `hederaTestnet`: `did:hedera` on Hedera testnet, through `@credo-ts/hedera`, paid by the
 *   operator account in `HEDERA_OPERATOR_ID` and `HEDERA_OPERATOR_KEY`.
 *
 * The Identity Service writes the DIDs of its tenants on the same ledger (its `DID_METHODS` must
 * include the method); the demo's own agents write the publishers' DIDs and resolve everyone's.
 */

import { DidsModule, JwkDidResolver, Module } from '@credo-ts/core'
import { HederaDidRegistrar, HederaDidResolver, HederaModule } from '@credo-ts/hedera'

import { IndyBesuDidRegistrar, IndyBesuDidResolver, IndyBesuModule } from '../vendor/indy-besu'
import { chainNetworkName } from './chain-network'

export type ChainNetwork = 'hederaTestnet' | 'indybesu'
export type LedgerDidMethod = 'hedera' | 'indybesu'

export interface HederaLedger {
  network: 'hederaTestnet'
  didMethod: 'hedera'
  hedera: { network: string; operatorId: string; operatorKey: string }
}

export interface IndyBesuLedger {
  network: 'indybesu'
  didMethod: 'indybesu'
  indyBesu: {
    chainId: number
    nodeAddress: string
    /** The network segment of the DIDs (`did:indybesu:<network>:…`), as the Identity Service's `INDY_BESU_NETWORK`. */
    didNetwork: string
    endorserPrivateKey?: string
  }
}

export type Ledger = HederaLedger | IndyBesuLedger

/**
 * A genesis trustee of the local network (a well-known development key, public on purpose), and not
 * the account the Identity Service endorses with: two writers sending from one account race for
 * its nonce. Never use it outside local development.
 */
export const INDY_BESU_DEV_ENDORSER_KEY = '0xae6ae8e5ccbfb04590405997ee2d52d2b330726137b875053c36d94e974d162f'

export function ledgerFromEnv(env: NodeJS.ProcessEnv = process.env): Ledger {
  const network = chainNetworkName(env)

  if (network === 'hederaTestnet') {
    const operatorId = env.HEDERA_OPERATOR_ID
    const operatorKey = env.HEDERA_OPERATOR_KEY
    if (!operatorId || !operatorKey) {
      throw new Error('CHAIN_NETWORK=hederaTestnet needs HEDERA_OPERATOR_ID and HEDERA_OPERATOR_KEY (see .env.example)')
    }
    return {
      network,
      didMethod: 'hedera',
      hedera: { network: env.HEDERA_NETWORK || 'testnet', operatorId, operatorKey },
    }
  }

  if (network === 'indybesu') {
    const chainId = Number(env.INDY_BESU_CHAIN_ID || 1337)
    if (!Number.isInteger(chainId) || chainId <= 0) throw new Error(`INDY_BESU_CHAIN_ID is not a chain id: ${chainId}`)
    return {
      network,
      didMethod: 'indybesu',
      indyBesu: {
        chainId,
        nodeAddress: env.INDY_BESU_NODE_ADDRESS || 'http://localhost:8545',
        didNetwork: env.INDY_BESU_NETWORK || 'testnet',
        endorserPrivateKey: env.INDY_BESU_ENDORSER_PRIVATE_KEY || INDY_BESU_DEV_ENDORSER_KEY,
      },
    }
  }

  throw new Error(`CHAIN_NETWORK must be hederaTestnet or indybesu, not "${network}"`)
}

/**
 * The Credo modules that make an agent resolve DIDs of the ledger, and with `write` also create and
 * update them. `did:key`, `did:peer` and `did:jwk` resolve on either ledger (holder bindings).
 */
export function ledgerModules(ledger: Ledger, options: { write: boolean }): Record<string, Module> {
  if (ledger.network === 'hederaTestnet') {
    return {
      hedera: new HederaModule({ networks: [ledger.hedera] as never }),
      dids: new DidsModule({
        resolvers: [new HederaDidResolver(), new JwkDidResolver()],
        registrars: options.write ? [new HederaDidRegistrar()] : undefined,
      }),
    }
  }

  const { endorserPrivateKey, didNetwork: _didNetwork, ...connection } = ledger.indyBesu
  return {
    indybesu: new IndyBesuModule({ ...connection, endorserPrivateKey: options.write ? endorserPrivateKey : undefined }),
    dids: new DidsModule({
      resolvers: [new IndyBesuDidResolver(), new JwkDidResolver()],
      registrars: options.write ? [new IndyBesuDidRegistrar()] : undefined,
    }),
  }
}
