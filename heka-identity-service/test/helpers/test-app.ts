import { AnonCredsModule } from '@credo-ts/anoncreds'
import { AskarModule } from '@credo-ts/askar'
import {
  DidsModule,
  KeyDidRegistrar,
  KeyDidResolver,
  WebDidResolver,
  JwkDidResolver,
  PeerDidResolver,
  PeerDidRegistrar,
  JwkDidRegistrar,
} from '@credo-ts/core'
import { DidCommMessagePickupModule } from '@credo-ts/didcomm'
import { HederaAnonCredsRegistry, HederaDidRegistrar, HederaDidResolver } from '@credo-ts/hedera'
import { IndyVdrAnonCredsRegistry, IndyVdrModule } from '@credo-ts/indy-vdr'
import { OpenId4VcIssuerModule, OpenId4VcVerifierModule } from '@credo-ts/openid4vc'
import { NativeAnoncreds } from '@hyperledger/anoncreds-nodejs'
import { indyVdr } from '@hyperledger/indy-vdr-nodejs'
import { INestApplication } from '@nestjs/common'
import { ConfigType } from '@nestjs/config'
import { Test } from '@nestjs/testing'
import { NativeAskar } from '@openwallet-foundation/askar-nodejs'

import { IndyBesuDidRegistrar, IndyBesuDidResolver } from 'common/indy-besu-vdr'
import { IndyBesuAnonCredsRegistry } from 'common/indy-besu-vdr/anoncreds/IndyBesuAnonCredsRegistry'
import { IndyDidRegistrar, IndyDidResolver } from 'common/indy-vdr/indy-did'
import AppConfig from 'config/express'
import { TailsService } from 'revocation/revocation-registry/tails.service'
import { AppModule } from 'src/app.module'
import { startApp } from 'src/app.starter'
import { AGENT_MODULES_TOKEN, getAgencyModulesMap } from 'src/common/agent/agent-modules.provider'
import { HekaHederaModule } from 'src/common/agent/hedera'
import AgentConfig from 'src/config/agent'
import FileStorageConfig from 'src/config/file-storage'
import MikroOrmConfig from 'src/config/mikro-orm'
import OidcConfig from 'src/config/oidc'
import PinoConfig from 'src/config/pino'
import RoleModelConfig from 'src/config/role-model'
import { createCredentialRequestToCredentialMapper } from 'src/utils/oid4vc'
import TestAgentConfig from 'test/config/agent'
import TestFileStorageConfig from 'test/config/file-storage'
import TestMikroOrmConfig from 'test/config/mikro-orm'
import TestOidcConfig from 'test/config/oidc'
import { uuid } from 'utils/misc'

import { testDbHost, testDbPassword, testDbPort, testDbUser } from '../config/db'

export interface TestAppOptions {
  // Enforce role capabilities (`ROLE_MODEL_ENABLED=true`). Defaults to `false`, as in production.
  roleModelEnabled?: boolean
  // Askar store of the agent. Defaults to a new store per app start; pass the same id to restart an app on the same
  // tenants (e.g. switching ROLE_MODEL_ENABLED with existing data).
  storeId?: string
}

export async function startTestApp(options: TestAppOptions = {}): Promise<INestApplication> {
  const storeId = options.storeId ?? `tenant-${uuid()}`

  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(MikroOrmConfig.KEY)
    .useFactory({
      factory: TestMikroOrmConfig,
    })
    .overrideProvider(RoleModelConfig.KEY)
    .useValue({ enabled: options.roleModelEnabled ?? false })
    .overrideProvider(AgentConfig.KEY)
    .useFactory({
      factory: TestAgentConfig,
    })
    .overrideProvider(FileStorageConfig.KEY)
    .useFactory({
      factory: TestFileStorageConfig,
    })
    .overrideProvider(OidcConfig.KEY)
    .useFactory({
      factory: TestOidcConfig,
    })
    // Log errors only, without changing process.env.PINO_LEVEL for the test files that run later in the same process
    .overrideProvider(PinoConfig.KEY)
    .useFactory({
      factory: () => ({ ...PinoConfig(), level: 'error' }),
    })
    .overrideProvider(AGENT_MODULES_TOKEN)
    .useFactory({
      factory: (appConfig: ConfigType<typeof AppConfig>, agencyConfig: ConfigType<typeof AgentConfig>) => {
        const agencyModules = getAgencyModulesMap(appConfig, agencyConfig)

        return {
          ...agencyModules,
          // The service's wallet scheme, with a store of its own in the test database
          askar: new AskarModule({
            askar: NativeAskar.instance,
            multiWalletDatabaseScheme: agencyModules.askar.config.multiWalletDatabaseScheme,
            store: {
              id: storeId,
              key: storeId,
              database: {
                type: 'postgres',
                config: {
                  host: `${testDbHost}:${testDbPort}`,
                },
                credentials: {
                  account: testDbUser,
                  password: testDbPassword,
                },
              },
            },
          }),
          dids: new DidsModule({
            resolvers: [
              new KeyDidResolver(),
              new PeerDidResolver(),
              new JwkDidResolver(),
              new WebDidResolver(),
              new IndyDidResolver(),
              new IndyBesuDidResolver(),
              new HederaDidResolver(),
            ],
            registrars: [
              new KeyDidRegistrar(),
              new PeerDidRegistrar(),
              new JwkDidRegistrar(),
              new IndyDidRegistrar(),
              new IndyBesuDidRegistrar(),
              new HederaDidRegistrar(),
            ],
          }),
          messagePickup: new DidCommMessagePickupModule(),
          anoncreds: new AnonCredsModule({
            //registries: [new TestDsrAnonCredsRegistry()],
            registries: [
              new IndyVdrAnonCredsRegistry(),
              new IndyBesuAnonCredsRegistry(),
              new HederaAnonCredsRegistry(),
            ],
            anoncreds: NativeAnoncreds.instance,
            tailsFileService: new TailsService(appConfig),
          }),
          ledgerSdk: new IndyVdrModule({
            indyVdr,
            networks: agencyConfig.networks,
          }),
          openId4VcIssuer: new OpenId4VcIssuerModule({
            baseUrl: agencyConfig.oidConfig.issuanceEndpoint,
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            app: agencyConfig.oidConfig.app as any,
            credentialRequestToCredentialMapper: createCredentialRequestToCredentialMapper(
              agencyConfig.mdlIssuerCertificate,
              agencyConfig.mdlIssuerPrivateKeyJwk,
            ),
          }),
          openId4VcVerifier: new OpenId4VcVerifierModule({
            baseUrl: agencyConfig.oidConfig.verificationEndpoint,
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            app: agencyConfig.oidConfig.app as any,
          }),
          hedera: new HekaHederaModule({
            networks: [
              {
                network: AgentConfig().hederaNetwork,
                operatorId: AgentConfig().hederaOperatorId,
                operatorKey: AgentConfig().hederaOperatorKey,
              },
            ],
          }),
        }
      },
      inject: [AppConfig.KEY, AgentConfig.KEY],
    })
    .compile()
  const app = moduleRef.createNestApplication({ bufferLogs: true })

  await startApp(app)

  return app
}
