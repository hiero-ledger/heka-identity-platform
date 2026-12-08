import { TOKENS, useServices, useStore } from '@bifold/core'
import { useCredentialByState } from '@bifold/react-hooks'
import { AnonCredsCredentialMetadataKey } from '@credo-ts/anoncreds'
import { DidCommCredentialExchangeRecord, DidCommCredentialState } from '@credo-ts/didcomm'
import { usePrevious } from '@heka-wallet/shared'
import { isEqual } from 'lodash'
import { useCallback, useEffect, useRef, useState } from 'react'

import { useMdocRecords, useSdJwtVcRecords, useW3cCredentialRecords } from '../contexts'
import { useHekaAgent } from '../utils/agent'
import { formatError } from '../utils/error'

import { mapCredentialRecord } from './mappers'
import { Credential, CredentialRecord } from './types'

function compareCredentialRecordsByMostRecent(first: CredentialRecord, second: CredentialRecord): number {
  if (!first.createdAt && !second.createdAt) return 0
  else if (!first.createdAt) return -1
  else if (!second.createdAt) return 1

  return new Date(second.createdAt).valueOf() - new Date(first.createdAt).valueOf()
}

interface CredentialsState {
  credentials: Credential[]
  // Stored records that failed to map, e.g. one the current libraries can no longer decode; they don't set `error`
  unreadableRecords: CredentialRecord[]
  isLoading: boolean
  error?: unknown
  // True when only a provider failed: the credentials that did load are current and usable
  isPartial: boolean
  reload: () => void
}

export const useCredentials = (maxCount?: number): CredentialsState => {
  const { agent } = useHekaAgent()

  const [store] = useStore()

  const [{ credentialHideList }] = useServices([TOKENS.CONFIG])

  const { w3cCredentialRecords, isLoading: isW3cCredentialsLoading, error: w3cError } = useW3cCredentialRecords()
  const { sdJwtVcRecords, isLoading: isSdJwtCredentialsLoading, error: sdJwtError } = useSdJwtVcRecords()
  const { mdocCredentialRecords, isLoading: isMdocCredentialsLoading, error: mdocError } = useMdocRecords()

  const credentialExchangeRecords = useCredentialByState([
    DidCommCredentialState.CredentialReceived,
    DidCommCredentialState.Done,
  ])
  const previousDidCommCredentialExchangeRecords = usePrevious(credentialExchangeRecords)

  const [anoncredsCredentials, setAnoncredsCredentials] = useState(credentialExchangeRecords)

  // Workaround to avoid re-rendering on every update to CredentialExchange records (which cause array reference to change)
  // Example - new credential offers
  useEffect(() => {
    if (
      previousDidCommCredentialExchangeRecords &&
      isEqual(credentialExchangeRecords, previousDidCommCredentialExchangeRecords)
    ) {
      return
    }

    setAnoncredsCredentials(credentialExchangeRecords)
  }, [credentialExchangeRecords, previousDidCommCredentialExchangeRecords])

  const [credentials, setCredentials] = useState<Credential[]>([])
  const [unreadableRecords, setUnreadableRecords] = useState<CredentialRecord[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<unknown>()

  // Each call, even one that can't load yet because the agent changed or shut down, makes earlier loads outdated:
  // a load that overlapped an agent shutdown or finished after a newer one must not overwrite the state
  const latestLoad = useRef(0)

  const loadCredentials = useCallback(async () => {
    const load = ++latestLoad.current
    if (!agent?.isInitialized || isW3cCredentialsLoading || isSdJwtCredentialsLoading || isMdocCredentialsLoading)
      return

    const isLatestLoad = () => load === latestLoad.current

    setIsLoading(true)
    setError(undefined)
    try {
      let anoncredsCredentialsToShow: DidCommCredentialExchangeRecord[] = anoncredsCredentials

      // Filter out hidden credentials when not in dev mode
      if (!store.preferences.developerModeEnabled) {
        anoncredsCredentialsToShow = anoncredsCredentials.filter((credential) => {
          const credDefId = credential.metadata?.get(AnonCredsCredentialMetadataKey)?.credentialDefinitionId
          return !credentialHideList?.includes(credDefId)
        })
      }

      // Extract W3C ids for Anoncreds credentials
      const w3cAnoncredsRecordIds = anoncredsCredentialsToShow.flatMap((record) =>
        record.credentials
          .filter((binding) => binding.credentialRecordType === 'w3c')
          .map((binding) => binding.credentialRecordId)
      )

      let credentialRecords: CredentialRecord[] = [
        ...anoncredsCredentialsToShow,
        // Filter W3C records that already presented by Anocreds (Credential exchange) records
        ...w3cCredentialRecords.filter((record) => !w3cAnoncredsRecordIds.includes(record.id)),
        ...sdJwtVcRecords,
        ...mdocCredentialRecords,
      ]

      credentialRecords.sort(compareCredentialRecordsByMostRecent)

      if (maxCount) {
        credentialRecords = credentialRecords.slice(0, maxCount)
      }

      const results = await Promise.allSettled(credentialRecords.map((record) => mapCredentialRecord(record, agent)))
      if (!isLatestLoad()) return

      const credentialsData: Credential[] = []
      const unreadableRecordsData: CredentialRecord[] = []
      results.forEach((result, index) => {
        if (result.status === 'fulfilled') {
          credentialsData.push(result.value)
          return
        }

        const record = credentialRecords[index]
        agent.config.logger.error('Failed to load a credential', {
          credentialRecordId: record.id,
          recordType: record.type,
          error: formatError(result.reason),
        })
        unreadableRecordsData.push(record)
      })

      setCredentials(credentialsData)
      setUnreadableRecords(unreadableRecordsData)
    } catch (e) {
      if (!isLatestLoad()) return
      agent.config.logger.error('Failed to load credentials', { error: formatError(e) })
      setError(e)
    } finally {
      if (isLatestLoad()) setIsLoading(false)
    }
  }, [
    agent,
    isSdJwtCredentialsLoading,
    isW3cCredentialsLoading,
    isMdocCredentialsLoading,
    anoncredsCredentials,
    w3cCredentialRecords,
    sdJwtVcRecords,
    mdocCredentialRecords,
    store.preferences.developerModeEnabled,
    credentialHideList,
    maxCount,
  ])

  useEffect(() => {
    loadCredentials()
  }, [loadCredentials])

  // A provider that failed to load contributes no records, so its error is reported with the partial list
  const providerError = w3cError ?? sdJwtError ?? mdocError
  return {
    credentials,
    unreadableRecords,
    isLoading,
    error: error ?? providerError,
    isPartial: !error && !!providerError,
    reload: loadCredentials,
  }
}
