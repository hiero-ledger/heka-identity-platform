import { DispatchAction, useAuth, useStore, TOKENS, EventTypes, BifoldError, useServices } from '@bifold/core'
import { DidCommHttpOutboundTransport, DidCommWsOutboundTransport } from '@credo-ts/didcomm'
import { GlobalLogger } from '@heka-wallet/shared'
import React, { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { DeviceEventEmitter } from 'react-native'
import { Config } from 'react-native-config'

import LoadingView from '../components/views/LoadingView'
import { indyBesuConfig, isExampleCredentialEnabled, isPublicInvitationEnabled } from '../config'
import {
  createAgent,
  createPublicDidOrGetExisting,
  createPublicInvitationWhenMediatorReady,
  ensureExampleCredentialCreated,
  getMediatorSource,
  HekaWalletAgent,
  loadWalletTrustCache,
  OnMediatorReady,
  refreshWalletTrustSources,
  scheduleWalletTrustRefresh,
  TRUST_CONFIGURATION_ERRORS,
  trySetupMediator,
  tryRestartExistingAgent,
  createAnoncredsLinkSecretIfRequired,
  useHekaAgent,
} from '../utils/agent'
import { TrustSourceRefreshResult } from '../utils/trust/loteTrustSource'

const fileLogger = GlobalLogger.createContextLogger('Splash')

/**
 * To customize this splash screen set the background color of the
 * iOS and Android launch screen to match the background color of this view.
 */
export const Splash: React.FC = () => {
  const { t } = useTranslation()

  const [store, dispatch] = useStore()
  const { agent, setAgent, setPublicDid } = useHekaAgent()
  const { getWalletSecret } = useAuth()

  const [indyLedgers, logger] = useServices([TOKENS.UTIL_LEDGERS, TOKENS.UTIL_LOGGER])

  const [mounted, setMounted] = useState(false)

  // Defer agent initialization until the screen has mounted to avoid running it
  // against a half-initialized component tree.
  useEffect(() => {
    setMounted(true)
  }, [])

  // Heka does not use device attestation (config.enableAttestation = false).
  // However, the agent-initialization onboarding step (isAgentInitializationComplete)
  // requires attestation to be marked complete.
  useEffect(() => {
    if (!store.authentication.didAuthenticate || store.attestation.isAttestationComplete) {
      return
    }

    dispatch({ type: DispatchAction.SET_ATTESTATION_COMPLETED, payload: [true] })
  }, [store.authentication.didAuthenticate, store.attestation.isAttestationComplete, dispatch])

  // The init changes its own dependencies (store dispatches, the loaded wallet secret); a re-run must not start a second agent.
  const isInitInProgressRef = useRef(false)

  useEffect(() => {
    if (
      !mounted ||
      !store.authentication.didAuthenticate ||
      !store.onboarding.didConsiderBiometry ||
      agent?.isInitialized ||
      isInitInProgressRef.current
    ) {
      return
    }

    // The public invitation is created only once the default mediator is set up,
    // otherwise it would not be able to receive DIDComm messages
    const getOnMediatorReady = (targetAgent: HekaWalletAgent): OnMediatorReady | undefined => {
      if (!isPublicInvitationEnabled) return undefined

      return async () => {
        const invitationUrl = await createPublicInvitationWhenMediatorReady(
          targetAgent,
          store.preferences.walletName ?? 'Heka Wallet'
        )
        logger.info(`Public invitation URL: ${invitationUrl}`)
      }
    }

    const initAgent = async (): Promise<void> => {
      isInitInProgressRef.current = true
      try {
        const walletSecret = await getWalletSecret()
        if (!walletSecret?.key) {
          logger.warn('Wallet secret is not defined')
          return
        }

        const mediatorSource = getMediatorSource(
          { mediatorUrl: Config.MEDIATOR_URL, mediatorPublicDid: Config.MEDIATOR_PUBLIC_DID },
          logger
        )

        const logTrustRefresh = (results: TrustSourceRefreshResult[]): void => {
          for (const result of results) {
            if (result.ok) {
              logger.info(`Trust source ${result.sourceId} refreshed: ${result.anchorCount} anchor(s)`)
            } else {
              logger.info(`Trust source ${result.sourceId} refresh skipped: ${result.reason}`)
            }
          }
        }

        // Load the cached trust lists, then refresh from the network; fire-and-forget so startup never blocks.
        // Then refresh daily while the app runs.
        const bootstrapTrustSources = (readyAgent: HekaWalletAgent): void => {
          // Re-log the startup trust-configuration errors through the app logger.
          for (const error of TRUST_CONFIGURATION_ERRORS) logger.warn(`Trust configuration error — ${error}`)
          void loadWalletTrustCache(readyAgent)
            .then((loaded) => {
              for (const entry of loaded) {
                if (entry.ok) {
                  logger.info(
                    `Trust source ${entry.sourceId} loaded from cache: ${entry.anchorCount} anchor(s)${entry.stale ? ' (stale)' : ''}`
                  )
                }
              }
            })
            .catch((error) => logger.warn(`Trust cache load failed: ${error}`))
            .then(() => refreshWalletTrustSources(readyAgent))
            .then(logTrustRefresh)
            .catch((error) => logger.warn(`Trust source refresh failed: ${error}`))
          scheduleWalletTrustRefresh(readyAgent, logTrustRefresh)
        }

        if (agent) {
          logger.info('Agent already initialized, restarting...')

          const isAgentRestarted = await tryRestartExistingAgent(agent, walletSecret)

          if (isAgentRestarted) {
            bootstrapTrustSources(agent)

            // Public DID already exists here, so there is no need to wait for the mediator.
            // The public invitation, if it does not exist yet, is created once the mediator is set up.
            if (mediatorSource) {
              void trySetupMediator(agent, mediatorSource, getOnMediatorReady(agent))
            }

            // The onboarding workflow transitions to the main stack automatically once
            // the agent is set — no navigation needed here.
            return
          }
        }

        logger.info('No agent initialized, creating a new one')

        const newAgent = await createAgent({
          walletSecret,
          indyLedgers,
          indyBesuConfig,
        })

        const wsTransport = new DidCommWsOutboundTransport()
        const httpTransport = new DidCommHttpOutboundTransport()

        newAgent.didcomm.registerOutboundTransport(wsTransport)
        newAgent.didcomm.registerOutboundTransport(httpTransport)

        await newAgent.initialize()

        bootstrapTrustSources(newAgent)

        await createAnoncredsLinkSecretIfRequired(newAgent)

        // We don't need to use Indy -> Askar migration, but still need to set a flag that migration is complete
        // Otherwise, we may get side effects from Bifold side
        if (!store.migration.didMigrateToAskar) {
          dispatch({
            type: DispatchAction.DID_MIGRATE_TO_ASKAR,
          })
        }

        // If the mediator is set up right away, the public invitation is created here, before the agent is set.
        // Otherwise it is created later, when the background mediator setup succeeds.
        if (mediatorSource) {
          await trySetupMediator(newAgent, mediatorSource, getOnMediatorReady(newAgent))
        } else {
          logger.warn(
            'Neither MEDIATOR_URL nor MEDIATOR_PUBLIC_DID is set, inbound DIDComm messages will not be received'
          )
          if (isPublicInvitationEnabled) {
            logger.warn(
              'Neither MEDIATOR_URL nor MEDIATOR_PUBLIC_DID is set, the public invitation is not created because it requires a mediator'
            )
          }
        }

        // The public DID is created even if the mediator is not set up yet. OpenID4VC flows don't use it; if it lacks
        // mediator routing, the public invitation uses inline services instead (see 'createPublicInvitationOrGetExisting')
        const publicDid = await createPublicDidOrGetExisting(newAgent)
        logger.info(`Public DID: ${publicDid}`)

        if (isExampleCredentialEnabled) {
          await ensureExampleCredentialCreated(newAgent)
        }

        setAgent(newAgent)
        setPublicDid(publicDid)

        // The onboarding workflow transitions to the main stack automatically once
        // the agent is set — no navigation needed here.
      } catch (err: unknown) {
        // The Bifold logger does not reach log.txt; keep the stack for diagnosis.
        fileLogger.error('Agent initialization failed:', (err as Error)?.stack ?? err)
        const error = new BifoldError(
          t('Error.Title1045'),
          t('Error.Message1045'),
          (err as Error)?.message ?? err,
          1045
        )
        DeviceEventEmitter.emit(EventTypes.ERROR_ADDED, error)
      } finally {
        isInitInProgressRef.current = false
      }
    }

    initAgent()
  }, [
    t,
    logger,
    agent,
    dispatch,
    getWalletSecret,
    setAgent,
    setPublicDid,
    indyLedgers,
    mounted,
    store.authentication.didAuthenticate,
    store.onboarding.didConsiderBiometry,
    store.preferences.walletName,
    store.migration.didMigrateToAskar,
  ])

  return <LoadingView />
}
