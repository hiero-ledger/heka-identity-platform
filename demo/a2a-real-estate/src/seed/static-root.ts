import { resolve } from 'node:path'

/** The generated sites of one ledger, static/<network>/<domain>/…: the two ledgers never overwrite each other. */
export function staticRoot(network = process.env.CHAIN_NETWORK || 'hederaTestnet'): string {
  return resolve(process.cwd(), 'static', network)
}
