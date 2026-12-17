import type { GetTrustedIssuersForVerification, VerificationSigner } from '@credo-ts/core'
import type { OpenId4VcVerificationTypes } from '@credo-ts/openid4vc'
import type { VerifierTrustAnchorService } from 'mdoc-issuer-ca'

import { Agent as CredoAgent, BaseAgent, LogLevel } from '@credo-ts/core'
import { DidCommHttpOutboundTransport, DidCommWsOutboundTransport } from '@credo-ts/didcomm'
import { agentDependencies, DidCommHttpInboundTransport, DidCommWsInboundTransport } from '@credo-ts/node'
import { OnApplicationShutdown } from '@nestjs/common'
import { ConfigType } from '@nestjs/config'
import { ModuleRef } from '@nestjs/core'

import { Logger, LoggerProvider } from 'common/logger'
import AgentConfig from 'config/agent'
import { VERIFIER_TRUST_ANCHOR_SERVICE } from 'mdoc-issuer-ca/mdoc-issuer-ca.tokens'

import { summarizeAgentConfig } from './agent-config-summary'
import { AgencyModulesMap, AGENT_MODULES_TOKEN, TenantModulesMap } from './agent-modules.provider'
import { CredoLogger } from './credo-logger'

type TrustedIssuersHook = GetTrustedIssuersForVerification<VerificationSigner, OpenId4VcVerificationTypes>

/**
 * Credo's global trust hook, which answers from {@link VerifierTrustAnchorService}. The service is resolved through
 * `ModuleRef` at each call: it depends on the agent, so it does not exist yet when the agent is created.
 *
 * The function goes into the root agent's `InitConfig` and stays the same for the life of the process. A tenant
 * agent's configuration is a copy of the root's `InitConfig`, so that is the one place from which the hook reaches
 * the tenants: a function set on the root agent later would not.
 */
export function buildTrustedIssuersHook(moduleRef: ModuleRef): TrustedIssuersHook {
  return (agentContext, verificationContext) =>
    moduleRef
      .get<VerifierTrustAnchorService>(VERIFIER_TRUST_ANCHOR_SERVICE, { strict: false })
      .getTrustedIssuersForVerification(agentContext, verificationContext)
}

export class Agent extends CredoAgent<AgencyModulesMap> implements OnApplicationShutdown {
  private readonly agencyLogger: Logger

  public constructor(
    public readonly agencyConfig: ConfigType<typeof AgentConfig>,
    agentModules: AgencyModulesMap,
    loggerProvider: LoggerProvider,
    getTrustedIssuersForVerification: TrustedIssuersHook,
  ) {
    super({
      config: {
        ...agencyConfig.initConfig,
        logger: new CredoLogger(loggerProvider.getLogger().child('CredoFramework'), LogLevel.Trace),
        getTrustedIssuersForVerification,
      },
      dependencies: agentDependencies,
      modules: agentModules,
    })

    this.agencyLogger = loggerProvider.getLogger().child('Agent')
  }

  public async initialize() {
    const logger = this.agencyLogger.child('initialize')
    logger.trace('>')

    // Log an allow-listed summary only: the config holds seeds, private keys and the wallet key and DB password
    logger.info({ agentConfig: summarizeAgentConfig(this.agencyConfig) }, 'Agent config')

    this.modules.didcomm.registerOutboundTransport(new DidCommHttpOutboundTransport())
    if (this.agencyConfig.httpPort) {
      this.modules.didcomm.registerInboundTransport(
        new DidCommHttpInboundTransport({ port: this.agencyConfig.httpPort }),
      )
    }

    this.modules.didcomm.registerOutboundTransport(new DidCommWsOutboundTransport())
    if (this.agencyConfig.wsPort) {
      this.modules.didcomm.registerInboundTransport(new DidCommWsInboundTransport({ port: this.agencyConfig.wsPort }))
    }

    await super.initialize()

    logger.trace('<')
  }

  public async onApplicationShutdown(signal?: string) {
    await this.shutdown()
  }
}

export const AGENT_TOKEN = 'Agent'

export const agentProvider = {
  provide: AGENT_TOKEN,
  useFactory: async (
    agencyConfig: ConfigType<typeof AgentConfig>,
    agentModules: AgencyModulesMap,
    loggerProvider: LoggerProvider,
    moduleRef: ModuleRef,
  ): Promise<Agent> => {
    const agent = new Agent(agencyConfig, agentModules, loggerProvider, buildTrustedIssuersHook(moduleRef))
    await agent.initialize()
    return agent
  },
  inject: [AgentConfig.KEY, AGENT_MODULES_TOKEN, LoggerProvider, ModuleRef],
}

export type TenantAgent = BaseAgent<TenantModulesMap>
