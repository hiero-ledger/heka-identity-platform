import { describe, expect, it } from 'vitest'

import { INDY_BESU_DEV_ENDORSER_KEY, ledgerFromEnv } from '../ledger'

describe('ledgerFromEnv', () => {
  it('runs on Hedera testnet when chosen, with the operator from the environment', () => {
    expect(
      ledgerFromEnv({ CHAIN_NETWORK: 'hederaTestnet', HEDERA_OPERATOR_ID: '0.0.1', HEDERA_OPERATOR_KEY: 'key' })
    ).toEqual({
      network: 'hederaTestnet',
      didMethod: 'hedera',
      hedera: { network: 'testnet', operatorId: '0.0.1', operatorKey: 'key' },
    })
  })

  it('refuses Hedera without an operator', () => {
    expect(() => ledgerFromEnv({ CHAIN_NETWORK: 'hederaTestnet' })).toThrow(
      /HEDERA_OPERATOR_ID and HEDERA_OPERATOR_KEY/
    )
  })

  it('runs on the local Indy Besu node by default, endorsing with a trustee of its own', () => {
    // A Hedera operator in the environment does not switch the ledger: only CHAIN_NETWORK does.
    expect(ledgerFromEnv({ HEDERA_OPERATOR_ID: '0.0.1', HEDERA_OPERATOR_KEY: 'key' })).toEqual({
      network: 'indybesu',
      didMethod: 'indybesu',
      indyBesu: {
        chainId: 1337,
        nodeAddress: 'http://localhost:8545',
        didNetwork: 'testnet',
        endorserPrivateKey: INDY_BESU_DEV_ENDORSER_KEY,
      },
    })
  })

  it('takes the Indy Besu node, chain, DID network and endorser from the environment', () => {
    const ledger = ledgerFromEnv({
      CHAIN_NETWORK: 'indybesu',
      INDY_BESU_NODE_ADDRESS: 'http://indy-besu:8545',
      INDY_BESU_CHAIN_ID: '2024',
      INDY_BESU_NETWORK: 'mainnet',
      INDY_BESU_ENDORSER_PRIVATE_KEY: '0xabc',
    })
    expect(ledger).toMatchObject({
      indyBesu: {
        nodeAddress: 'http://indy-besu:8545',
        chainId: 2024,
        didNetwork: 'mainnet',
        endorserPrivateKey: '0xabc',
      },
    })
  })

  it('refuses an unknown network and a chain id that is not one', () => {
    expect(() => ledgerFromEnv({ CHAIN_NETWORK: 'sepolia' })).toThrow(/hederaTestnet or indybesu, not "sepolia"/)
    expect(() => ledgerFromEnv({ CHAIN_NETWORK: 'indybesu', INDY_BESU_CHAIN_ID: 'x' })).toThrow(/not a chain id/)
  })
})
