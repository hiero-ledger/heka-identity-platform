import { renderHook, waitFor } from '@testing-library/react-native'

import { useContacts } from '../../src/utils/useContacts'

// Replaced, not mutated, per test so the hook sees stable records between renders.
let mockConnections: { records: unknown[]; loading: boolean } = { records: [], loading: false }
let mockBasicMessages: Record<string, unknown[]> = {}

const mockAgent = {
  isInitialized: true,
  config: { logger: { error: jest.fn() } },
  didcomm: {
    basicMessages: {
      findAllByQuery: jest.fn(
        async ({ connectionId }: { connectionId: string }) => mockBasicMessages[connectionId] ?? []
      ),
    },
    proofs: { findAllByQuery: jest.fn(async () => []) },
    credentials: { findAllByQuery: jest.fn(async () => []) },
  },
}

jest.mock('@bifold/core', () => {
  const store = [{ preferences: { developerModeEnabled: false } }]
  const services = [{ contactHideList: ['Hidden'] }]
  return {
    BifoldError: class extends Error {},
    EventTypes: { ERROR_ADDED: 'ErrorAdded' },
    TOKENS: { CONFIG: 'config' },
    useStore: () => store,
    useServices: () => services,
  }
})

jest.mock('@bifold/react-hooks', () => ({
  useConnections: () => mockConnections,
  useOptionalAgent: () => ({ agent: mockAgent }),
}))

jest.mock('@credo-ts/didcomm', () => ({
  DidCommConnectionType: { Mediator: 'mediator' },
  DidCommDidExchangeState: { Completed: 'completed' },
}))

jest.mock('react-i18next', () => {
  const translation = { t: (key: string) => key }
  return { useTranslation: () => translation }
})

const createConnection = (id: string, createdAt: string, overrides: object = {}) => ({
  id,
  theirLabel: id,
  connectionTypes: [],
  state: 'completed',
  createdAt: new Date(createdAt),
  ...overrides,
})

describe('useContacts', () => {
  afterEach(() => {
    mockConnections = { records: [], loading: false }
    mockBasicMessages = {}
  })

  it('keeps loading while the connections are still loading', () => {
    mockConnections = { records: [], loading: true }

    const { result } = renderHook(() => useContacts())

    expect(result.current.isLoading).toBe(true)
    expect(result.current.contacts).toEqual([])
  })

  it('stops loading with an empty list when there are no connections', async () => {
    const { result } = renderHook(() => useContacts())

    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(result.current.contacts).toEqual([])
  })

  it('clears the list when the last connection is removed', async () => {
    const contact = createConnection('Issuer', '2026-01-01T00:00:00Z')
    mockConnections = { records: [contact], loading: false }

    const { result, rerender } = renderHook(() => useContacts())
    await waitFor(() => expect(result.current.contacts).toEqual([contact]))

    mockConnections = { records: [], loading: false }
    rerender({})

    await waitFor(() => expect(result.current.contacts).toEqual([]))
    expect(result.current.isLoading).toBe(false)
  })

  it('lists completed contacts by latest activity, without mediators or hidden contacts', async () => {
    const older = createConnection('Issuer', '2026-01-01T00:00:00Z')
    const newer = createConnection('Verifier', '2026-02-01T00:00:00Z')
    mockBasicMessages = { Issuer: [{ createdAt: new Date('2026-03-01T00:00:00Z') }] }
    mockConnections = {
      records: [
        newer,
        older,
        createConnection('Mediator', '2026-04-01T00:00:00Z', { connectionTypes: ['mediator'] }),
        createConnection('Pending', '2026-04-01T00:00:00Z', { state: 'request-sent' }),
        createConnection('Hidden', '2026-04-01T00:00:00Z'),
      ],
      loading: false,
    }

    const { result } = renderHook(() => useContacts())

    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(result.current.contacts).toEqual([older, newer])
  })
})
