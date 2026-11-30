import { AskarMultiWalletDatabaseScheme } from '@credo-ts/askar'
import { describe, expect, it } from 'vitest'

import AgentConfig from 'config/agent'
import AppConfig from 'config/express'

import { getAgencyModulesMap } from '../agent-modules.provider'

describe('getAgencyModulesMap', () => {
  it('stores tenant wallets as profiles of the configured root Askar store', () => {
    const agencyConfig = AgentConfig()

    const { askar } = getAgencyModulesMap(AppConfig(), agencyConfig)

    expect(askar.config.multiWalletDatabaseScheme).toBe(AskarMultiWalletDatabaseScheme.ProfilePerWallet)
    expect(askar.config.store).toBe(agencyConfig.askarStoreConfig)
  })
})
