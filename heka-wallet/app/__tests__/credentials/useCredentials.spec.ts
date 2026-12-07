import { act, renderHook, waitFor } from '@testing-library/react-native'

import { mockFunction } from '../../../jest-helpers/helpers'
import { mapCredentialRecord } from '../../src/credentials/mappers'
import { useCredentials } from '../../src/credentials/useCredentials'

const mockAgent = { isInitialized: true, config: { logger: { error: jest.fn() } } }

jest.mock('@bifold/core', () => {
  const store = [{ preferences: { developerModeEnabled: false } }]
  const services = [{ credentialHideList: [] }]
  return {
    TOKENS: { CONFIG: 'config' },
    useStore: () => store,
    useServices: () => services,
  }
})

jest.mock('@bifold/react-hooks', () => {
  const records: unknown[] = []
  return { useCredentialByState: () => records }
})

jest.mock('@credo-ts/anoncreds', () => ({ AnonCredsCredentialMetadataKey: 'anonCredsCredentialMetadata' }))

jest.mock('@credo-ts/didcomm', () => ({
  DidCommCredentialState: { CredentialReceived: 'credential-received', Done: 'done' },
}))

jest.mock('@heka-wallet/shared', () => ({ usePrevious: () => undefined }))

// Replaced, not mutated, per test so the hook sees stable records between renders.
let mockMdocState: { mdocCredentialRecords: unknown[]; isLoading: boolean; error?: unknown } = {
  mdocCredentialRecords: [],
  isLoading: false,
}

jest.mock('../../src/contexts', () => {
  const w3c = { w3cCredentialRecords: [], isLoading: false }
  const sdJwt = { sdJwtVcRecords: [{ id: 'sd-jwt-record-id', createdAt: new Date() }], isLoading: false }
  return {
    useW3cCredentialRecords: () => w3c,
    useSdJwtVcRecords: () => sdJwt,
    useMdocRecords: () => mockMdocState,
  }
})

// Replaced per test to simulate an agent change
let mockCurrentAgent: { isInitialized: boolean } = mockAgent

jest.mock('../../src/utils/agent', () => ({ useHekaAgent: () => ({ agent: mockCurrentAgent }) }))

jest.mock('../../src/credentials/mappers', () => ({ mapCredentialRecord: jest.fn() }))

describe('useCredentials', () => {
  afterEach(() => {
    mockMdocState = { mdocCredentialRecords: [], isLoading: false }
    mockCurrentAgent = mockAgent
  })

  it('lists the other credentials when one record cannot be mapped', async () => {
    const error = new Error('Error decoding UnprotectedHeaders')
    const unreadableRecord = { id: 'mdoc-record-id', type: 'MdocRecord', createdAt: new Date('2026-06-19') }
    mockMdocState = { mdocCredentialRecords: [unreadableRecord], isLoading: false }
    const credential = { id: 'sd-jwt-record-id' }
    mockFunction(mapCredentialRecord).mockImplementation(async (record) => {
      if (record.id === unreadableRecord.id) throw error
      return credential as never
    })

    const { result } = renderHook(() => useCredentials())

    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(result.current.credentials).toEqual([credential])
    expect(result.current.unreadableRecords).toEqual([unreadableRecord])
    expect(result.current.error).toBeUndefined()
    expect(result.current.isPartial).toBe(false)
    expect(mockAgent.config.logger.error).toBeCalledTimes(1)
    expect(mockAgent.config.logger.error).toBeCalledWith('Failed to load a credential', {
      credentialRecordId: unreadableRecord.id,
      recordType: 'MdocRecord',
      error: error.stack,
    })
  })

  it('ignores the result of a load that a newer load replaced', async () => {
    let failFirstLoad: (error: Error) => void = () => undefined
    const credential = { id: 'sd-jwt-record-id' }
    mockFunction(mapCredentialRecord)
      .mockImplementationOnce(() => new Promise((_, reject) => (failFirstLoad = reject)))
      .mockResolvedValue(credential as never)

    const { result, rerender } = renderHook(({ maxCount }: { maxCount?: number }) => useCredentials(maxCount), {
      initialProps: {},
    })
    rerender({ maxCount: 5 })
    await waitFor(() => expect(result.current.credentials).toEqual([credential]))

    await act(async () => failFirstLoad(new Error('Agent shut down')))

    expect(result.current.credentials).toEqual([credential])
    expect(result.current.unreadableRecords).toEqual([])
    expect(result.current.isLoading).toBe(false)
    expect(mockAgent.config.logger.error).not.toBeCalled()
  })

  it('ignores the result of a load that overlapped an agent shutdown', async () => {
    let failLoad: (error: Error) => void = () => undefined
    mockFunction(mapCredentialRecord).mockImplementationOnce(() => new Promise((_, reject) => (failLoad = reject)))

    const { result, rerender } = renderHook(() => useCredentials())
    mockCurrentAgent = { ...mockAgent, isInitialized: false }
    rerender({})

    await act(async () => failLoad(new Error('Agent shut down')))

    expect(result.current.unreadableRecords).toEqual([])
    expect(mockAgent.config.logger.error).not.toBeCalled()
  })

  it('reports a provider load failure with the credentials that did load', async () => {
    const error = new Error('Storage unavailable')
    mockMdocState = { mdocCredentialRecords: [], isLoading: false, error }
    const credential = { id: 'sd-jwt-record-id' }
    mockFunction(mapCredentialRecord).mockResolvedValue(credential as never)

    const { result } = renderHook(() => useCredentials())

    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(result.current.error).toBe(error)
    expect(result.current.isPartial).toBe(true)
    expect(result.current.credentials).toEqual([credential])
    expect(result.current.unreadableRecords).toEqual([])
  })
})
