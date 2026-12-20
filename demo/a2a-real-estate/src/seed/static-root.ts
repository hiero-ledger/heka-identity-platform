import { resolve } from 'node:path'

import { chainNetworkName } from '../shared/chain-network'

/** The generated sites of one ledger, static/<network>/<domain>/…: the two ledgers never overwrite each other. */
export function staticRoot(network = chainNetworkName()): string {
  return resolve(process.cwd(), 'static', network)
}
