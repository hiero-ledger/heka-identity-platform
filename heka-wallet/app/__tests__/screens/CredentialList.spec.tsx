import { BottomTabBarHeightContext } from '@react-navigation/bottom-tabs'
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native'
import React from 'react'
import { DeviceEventEmitter } from 'react-native'
import Toast from 'react-native-toast-message'

import { useCredentials } from '../../src/credentials'
import { CredentialList } from '../../src/screens/CredentialList'

import { mockFunction } from '../../../jest-helpers/helpers'

jest.mock('@bifold/core', () => {
  const { Pressable, Text } = jest.requireActual('react-native')
  const services = [() => null, ({ message }: { message: string }) => <Text>{message}</Text>]
  return {
    BifoldError: class extends Error {
      constructor(title: string, description: string, message: string, code: number) {
        super(message)
        Object.assign(this, { title, description, code })
      }
    },
    ButtonLocation: { Right: 1 },
    EventTypes: { ERROR_ADDED: 'ErrorAdded' },
    formatTime: (date: Date) => date.toISOString().slice(0, 10),
    IconButton: ({ testID, onPress }: { testID: string; onPress: () => void }) => (
      <Pressable testID={testID} onPress={onPress} />
    ),
    Screens: { CredentialDetails: 'CredentialDetails' },
    ToastType: { Success: 'success' },
    TOKENS: {},
    useServices: () => services,
  }
})

jest.mock('@bifold/core/src/utils/credential', () => ({ toImageSource: jest.fn() }))

jest.mock('@heka-wallet/shared', () => {
  const theme = {
    IconSizes: {},
    BorderRadius: {},
    TextTheme: { title: {}, modalNormal: {}, normal: {} },
    Spacing: { md: 16, lg: 20 },
    TabTheme: { tabBarStyle: { position: 'absolute', height: 65, marginBottom: 16 } },
    BorderWidth: {},
    ColorPalette: { brand: {}, grayscale: {}, semantic: {} },
    HekaTextTheme: { bodySmall: {} },
    FontWeights: {},
  }
  return { useHekaTheme: () => theme }
})

// The real package index needs the full @react-navigation/core, which is mocked below; the context is all the screen uses
jest.mock('@react-navigation/bottom-tabs', () => ({
  BottomTabBarHeightContext: jest.requireActual('react').createContext(undefined),
}))

jest.mock('@react-navigation/core', () => {
  const navigation = { navigate: jest.fn() }
  return { useNavigation: () => navigation }
})

jest.mock('react-i18next', () => {
  const translation = {
    t: (key: string, options?: Record<string, unknown>) => [key, ...Object.values(options ?? {})].join(' '),
  }
  return { useTranslation: () => translation }
})

jest.mock('react-native-toast-message', () => ({ __esModule: true, default: { show: jest.fn() } }))

const mockMapCredentialRecord = jest.fn()
const mockRemoveCredentialRecord = jest.fn()

jest.mock('../../src/credentials', () => ({
  // The display helpers have their own coverage; here they only pick the first display entry
  findDisplay: (display?: unknown[]) => display?.[0],
  getOpenId4VcCredentialMetadata: jest.requireActual('../../src/credentials/metadata').getOpenId4VcCredentialMetadata,
  getOpenId4VcIssuerDisplay: (metadata: { issuer: { display: { name: string }[] } }) => metadata.issuer.display[0],
  mapCredentialRecord: (...args: unknown[]) => mockMapCredentialRecord(...args),
  useCredentials: jest.fn(),
  useCredentialRecordHelpers: () => ({ removeCredentialRecord: mockRemoveCredentialRecord }),
}))

const mockFindConnectionById = jest.fn()

jest.mock('../../src/utils/agent', () => {
  const agent = { didcomm: { connections: { findById: (...args: unknown[]) => mockFindConnectionById(...args) } } }
  return { useHekaAgent: () => ({ agent }) }
})

jest.mock('../../src/components/modals/ActionWarningModal', () => {
  const { Pressable, Text } = jest.requireActual('react-native')
  return {
    __esModule: true,
    ModalUsage: { CredentialRemove: 1 },
    default: ({ visible, onSubmit }: { visible?: boolean; onSubmit: () => void }) =>
      visible ? (
        <Pressable accessibilityRole="button" onPress={onSubmit}>
          <Text>confirm removal</Text>
        </Pressable>
      ) : null,
  }
})

jest.mock('../../src/components/views/LoadingView', () => {
  const { Text } = jest.requireActual('react-native')
  return { __esModule: true, default: () => <Text>loading</Text>, LoaderModal: () => <Text>removing</Text> }
})

const credential = {
  id: 'credential-id',
  display: { name: 'Diploma', issuer: { name: 'University' } },
}

const createdAt = new Date('2026-06-19T10:00:00Z')
const noMetadata = { get: () => null }
const unreadableRecord = { id: 'mdoc-record-id', type: 'MdocRecord', createdAt, metadata: noMetadata }

const mockReload = jest.fn()

describe('CredentialList', () => {
  it('shows the empty wallet message when nothing failed', () => {
    mockFunction(useCredentials).mockReturnValue({
      credentials: [],
      unreadableRecords: [],
      isLoading: false,
      isPartial: false,
      reload: mockReload,
    })

    render(<CredentialList />)

    expect(screen.getByText('Credentials.EmptyList')).toBeTruthy()
    expect(screen.queryByText('Credentials.LoadFailed')).toBeNull()
  })

  it('shows the load error instead of the empty wallet message', () => {
    mockFunction(useCredentials).mockReturnValue({
      credentials: [],
      unreadableRecords: [],
      isLoading: false,
      error: new Error('Failed'),
      isPartial: false,
      reload: mockReload,
    })

    render(<CredentialList />)

    expect(screen.getByText('Credentials.LoadFailed')).toBeTruthy()
    expect(screen.queryByText('Credentials.EmptyList')).toBeNull()
  })

  it('shows the load error above the credentials that did load', () => {
    mockFunction(useCredentials).mockReturnValue({
      credentials: [credential] as never,
      unreadableRecords: [],
      isLoading: false,
      error: new Error('Failed'),
      isPartial: true,
      reload: mockReload,
    })

    render(<CredentialList />)

    expect(screen.getByText('Credentials.LoadFailed')).toBeTruthy()
    expect(screen.getByText('Diploma')).toBeTruthy()
  })

  it('counts the credentials that could not be read when nothing else failed', () => {
    mockFunction(useCredentials).mockReturnValue({
      credentials: [credential] as never,
      unreadableRecords: [unreadableRecord] as never,
      isLoading: false,
      isPartial: false,
      reload: mockReload,
    })

    render(<CredentialList />)

    expect(screen.getByText('Credentials.LoadFailedCount 1')).toBeTruthy()
    expect(screen.getByText('Credentials.UnreadableHelp 1')).toBeTruthy()
    expect(screen.queryByText('Credentials.LoadFailed')).toBeNull()
    expect(screen.getByText('Credentials.Unreadable')).toBeTruthy()
    expect(screen.getByText('mdoc · Credentials.ReceivedOn 2026-06-19')).toBeTruthy()
    expect(screen.getByText('Diploma')).toBeTruthy()
  })

  it('names an unreadable credential from its stored OpenID4VC metadata', () => {
    const openId4VcMetadata = {
      credential: { display: [{ name: 'Mobile Driving Licence' }] },
      issuer: { display: [{ name: 'Heka Identity Service' }], id: 'https://issuer.example.com' },
    }
    const record = { ...unreadableRecord, metadata: { get: () => openId4VcMetadata } }
    mockFunction(useCredentials).mockReturnValue({
      credentials: [],
      unreadableRecords: [record] as never,
      isLoading: false,
      isPartial: false,
      reload: mockReload,
    })

    render(<CredentialList />)

    expect(screen.getByText('Mobile Driving Licence')).toBeTruthy()
    expect(screen.getByText('Heka Identity Service · mdoc · Credentials.ReceivedOn 2026-06-19')).toBeTruthy()
    expect(screen.queryByText('Credentials.Unreadable')).toBeNull()
  })

  it('names the issuer of an unreadable DIDComm credential after its connection', async () => {
    const record = {
      id: 'exchange-id',
      type: 'CredentialRecord',
      connectionId: 'connection-id',
      createdAt,
      metadata: noMetadata,
    }
    mockFindConnectionById.mockResolvedValue({ theirLabel: 'Faber College' })
    mockFunction(useCredentials).mockReturnValue({
      credentials: [],
      unreadableRecords: [record] as never,
      isLoading: false,
      isPartial: false,
      reload: mockReload,
    })

    render(<CredentialList />)

    expect(await screen.findByText('Faber College · AnonCreds · Credentials.ReceivedOn 2026-06-19')).toBeTruthy()
    expect(screen.getByText('Credentials.Unreadable')).toBeTruthy()
    expect(mockFindConnectionById).toBeCalledWith('connection-id')
  })

  it('keeps the generic entry when the connection of a DIDComm credential cannot be read', async () => {
    const record = {
      id: 'exchange-id',
      type: 'CredentialRecord',
      connectionId: 'connection-id',
      createdAt,
      metadata: noMetadata,
    }
    mockFindConnectionById.mockRejectedValue(new Error('Storage unavailable'))
    mockFunction(useCredentials).mockReturnValue({
      credentials: [],
      unreadableRecords: [record] as never,
      isLoading: false,
      isPartial: false,
      reload: mockReload,
    })

    render(<CredentialList />)

    await waitFor(() => expect(mockFindConnectionById).toBeCalled())
    expect(screen.getByText('Credentials.Unreadable')).toBeTruthy()
    expect(screen.getByText('AnonCreds · Credentials.ReceivedOn 2026-06-19')).toBeTruthy()
  })

  it('keeps the general message when a provider failed as well', () => {
    mockFunction(useCredentials).mockReturnValue({
      credentials: [],
      unreadableRecords: [unreadableRecord] as never,
      isLoading: false,
      error: new Error('Storage unavailable'),
      isPartial: true,
      reload: mockReload,
    })

    render(<CredentialList />)

    expect(screen.getByText('Credentials.LoadFailed')).toBeTruthy()
    expect(screen.queryByText('Credentials.LoadFailedCount 1')).toBeNull()
    expect(screen.getByText('Credentials.UnreadableHelp 1')).toBeTruthy()
    expect(screen.getByText('Credentials.Unreadable')).toBeTruthy()
  })

  it('does not report a wallet with only unreadable credentials as empty', () => {
    mockFunction(useCredentials).mockReturnValue({
      credentials: [],
      unreadableRecords: [unreadableRecord] as never,
      isLoading: false,
      isPartial: false,
      reload: mockReload,
    })

    render(<CredentialList />)

    expect(screen.getByText('Credentials.LoadFailedCount 1')).toBeTruthy()
    expect(screen.queryByText('Credentials.EmptyList')).toBeNull()
  })

  it('removes an unreadable credential after confirmation', async () => {
    mockFunction(useCredentials).mockReturnValue({
      credentials: [],
      unreadableRecords: [unreadableRecord] as never,
      isLoading: false,
      isPartial: false,
      reload: mockReload,
    })
    mockMapCredentialRecord.mockRejectedValue(new Error('Error decoding UnprotectedHeaders'))
    mockRemoveCredentialRecord.mockResolvedValue(undefined)

    render(<CredentialList />)

    expect(screen.queryByText('confirm removal')).toBeNull()
    fireEvent.press(screen.getByTestId('RemoveUnreadableCredential'))
    fireEvent.press(await screen.findByText('confirm removal'))

    await waitFor(() =>
      expect(Toast.show).toBeCalledWith({ type: 'success', text1: 'CredentialDetails.CredentialRemoved' })
    )
    expect(mockMapCredentialRecord).toBeCalledWith(unreadableRecord, expect.anything())
    expect(mockRemoveCredentialRecord).toBeCalledWith(unreadableRecord)
    expect(mockReload).not.toBeCalled()
  })

  it('lists a credential again instead of offering its removal when it can be read now', async () => {
    mockFunction(useCredentials).mockReturnValue({
      credentials: [],
      unreadableRecords: [unreadableRecord] as never,
      isLoading: false,
      isPartial: false,
      reload: mockReload,
    })
    mockMapCredentialRecord.mockResolvedValue({ id: unreadableRecord.id })

    render(<CredentialList />)

    fireEvent.press(screen.getByTestId('RemoveUnreadableCredential'))

    await waitFor(() => expect(mockReload).toBeCalled())
    expect(screen.queryByText('confirm removal')).toBeNull()
    expect(mockRemoveCredentialRecord).not.toBeCalled()
  })

  it('reports a failed removal of an unreadable credential', async () => {
    mockFunction(useCredentials).mockReturnValue({
      credentials: [],
      unreadableRecords: [unreadableRecord] as never,
      isLoading: false,
      isPartial: false,
      reload: mockReload,
    })
    mockMapCredentialRecord.mockRejectedValue(new Error('Error decoding UnprotectedHeaders'))
    mockRemoveCredentialRecord.mockRejectedValue(new Error('Storage unavailable'))
    const emitSpy = jest.spyOn(DeviceEventEmitter, 'emit')

    render(<CredentialList />)

    fireEvent.press(screen.getByTestId('RemoveUnreadableCredential'))
    fireEvent.press(await screen.findByText('confirm removal'))

    await waitFor(() => expect(emitSpy).toBeCalledWith('ErrorAdded', expect.objectContaining({ code: 1032 })))
    expect(Toast.show).not.toBeCalled()
  })

  it('marks revoked credentials in the list', () => {
    const revokedCredential = {
      id: 'revoked-credential-id',
      display: { name: 'Revoked diploma', issuer: { name: 'University' }, isRevoked: true },
    }
    mockFunction(useCredentials).mockReturnValue({
      credentials: [credential, revokedCredential] as never,
      unreadableRecords: [],
      isLoading: false,
      isPartial: false,
      reload: mockReload,
    })

    render(<CredentialList />)

    expect(screen.getAllByTestId('CredentialRevokedBadge')).toHaveLength(1)
    expect(screen.getByText('CredentialDetails.Revoked')).toBeTruthy()
  })

  it('does not mark credentials that are not revoked', () => {
    mockFunction(useCredentials).mockReturnValue({
      credentials: [credential] as never,
      unreadableRecords: [],
      isLoading: false,
      isPartial: false,
      reload: mockReload,
    })

    render(<CredentialList />)

    expect(screen.getByText('Diploma')).toBeTruthy()
    expect(screen.queryByTestId('CredentialRevokedBadge')).toBeNull()
  })

  it('lets the last credential scroll fully above the floating tab bar', () => {
    mockFunction(useCredentials).mockReturnValue({
      credentials: [credential] as never,
      unreadableRecords: [],
      isLoading: false,
      isPartial: false,
      reload: mockReload,
    })

    render(
      <BottomTabBarHeightContext.Provider value={65}>
        <CredentialList />
      </BottomTabBarHeightContext.Provider>
    )

    // Measured tab bar height + its bottom margin + spacing
    expect(screen.getByTestId('CredentialList').props.contentContainerStyle).toEqual(
      expect.objectContaining({ paddingBottom: 65 + 16 + 16 })
    )
  })

  it('adds no bottom space outside the tab navigator', () => {
    mockFunction(useCredentials).mockReturnValue({
      credentials: [credential] as never,
      unreadableRecords: [],
      isLoading: false,
      isPartial: false,
      reload: mockReload,
    })

    render(<CredentialList />)

    expect(screen.getByTestId('CredentialList').props.contentContainerStyle).toEqual(
      expect.objectContaining({ paddingBottom: 0 })
    )
  })
})
