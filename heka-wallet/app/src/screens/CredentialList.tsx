import {
  BifoldError,
  ButtonLocation,
  EventTypes,
  formatTime,
  IconButton,
  Screens as BifoldScreens,
  ToastType,
  TOKENS,
  useServices,
  NotificationStackParams,
} from '@bifold/core'
import { toImageSource } from '@bifold/core/src/utils/credential'
import { HekaTheme, useHekaTheme } from '@heka-wallet/shared'
import { useNavigation } from '@react-navigation/core'
import { StackNavigationProp } from '@react-navigation/stack'
import React, { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { DeviceEventEmitter, FlatList, Image, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import Toast from 'react-native-toast-message'

import { CredentialRevokedBadge } from '../components/misc/CredentialRevokedBadge'
import ActionWarningModal, { ModalUsage } from '../components/modals/ActionWarningModal'
import LoadingView, { LoaderModal } from '../components/views/LoadingView'
import {
  CredentialDisplay,
  CredentialRecord,
  findDisplay,
  getOpenId4VcCredentialMetadata,
  getOpenId4VcIssuerDisplay,
  mapCredentialRecord,
  useCredentialRecordHelpers,
  useCredentials,
} from '../credentials'
import { useFloatingTabBarInset } from '../hooks/useFloatingTabBarInset'
import { useHekaAgent } from '../utils/agent'

// An unreadable record has no decoded content, so its entry names its format, keyed by Credo record type
// (`CredentialRecord` is the DIDComm credential exchange record)
const RECORD_FORMAT_LABELS: Record<CredentialRecord['type'], string> = {
  MdocRecord: 'mdoc',
  SdJwtVcRecord: 'SD-JWT VC',
  W3cCredentialRecord: 'W3C VC',
  W3cV2CredentialRecord: 'W3C VC',
  CredentialRecord: 'AnonCreds',
}

const useStyles = ({
  IconSizes,
  BorderRadius,
  TextTheme,
  Spacing,
  BorderWidth,
  ColorPalette,
  HekaTextTheme,
  FontWeights,
}: HekaTheme) =>
  StyleSheet.create({
    container: {
      flexDirection: 'row',
      gap: Spacing.sm,
      paddingVertical: Spacing.xs,
      borderBottomColor: ColorPalette.brand.primaryDisabled,
      borderBottomWidth: BorderWidth.small,
    },
    logoContainer: {
      backgroundColor: ColorPalette.grayscale.white,
      borderRadius: BorderRadius.small,
      padding: Spacing.xxxs,
      paddingRight: Spacing.lg,
    },
    logo: {
      resizeMode: 'cover',
      width: IconSizes.large,
      height: IconSizes.large,
      borderRadius: BorderRadius.small,
      backgroundColor: ColorPalette.grayscale.white,
    },
    logoName: {
      ...TextTheme.title,
      width: IconSizes.large,
      height: IconSizes.large,
      fontSize: 0.5 * IconSizes.large,
      color: ColorPalette.grayscale.white,
    },
    textContainer: {
      gap: Spacing.xxxs,
    },
    credentialName: {
      ...TextTheme.modalNormal,
      fontWeight: FontWeights.bold,
    },
    issuerName: {
      ...HekaTextTheme.bodySmall,
      color: ColorPalette.grayscale.mediumGrey,
    },
    loadError: {
      ...TextTheme.normal,
      color: ColorPalette.semantic.error,
      paddingVertical: Spacing.sm,
    },
    unreadableHelp: {
      ...HekaTextTheme.bodySmall,
      color: ColorPalette.grayscale.mediumGrey,
      paddingBottom: Spacing.sm,
    },
    unreadableContainer: {
      alignItems: 'center',
    },
    unreadableTextContainer: {
      flex: 1,
      gap: Spacing.xxxs,
    },
  })

interface CredentialRowProps {
  credentialDisplay: CredentialDisplay
  onPress: () => void
}

export const CredentialRow: React.FC<CredentialRowProps> = ({ onPress, credentialDisplay }) => {
  const { t } = useTranslation()

  const theme = useHekaTheme()
  const styles = useStyles(theme)

  const logo = credentialDisplay.logo ?? credentialDisplay.issuer.logo

  return (
    <TouchableOpacity activeOpacity={0.8} disabled={onPress === undefined} onPress={onPress} style={styles.container}>
      <View style={[styles.logoContainer, { backgroundColor: credentialDisplay.backgroundColor }]}>
        {logo ? (
          <Image source={toImageSource(logo.url)} style={styles.logo} />
        ) : (
          <Text style={styles.logoName}>{(credentialDisplay.name ?? 'C')?.charAt(0).toUpperCase()}</Text>
        )}
      </View>
      <View style={styles.textContainer}>
        <Text style={styles.credentialName}>{credentialDisplay.name}</Text>
        <Text style={styles.issuerName}>
          {t('CredentialOffer.IssuedBy')} {credentialDisplay.issuer.name}
        </Text>
        {credentialDisplay.isRevoked && <CredentialRevokedBadge />}
      </View>
    </TouchableOpacity>
  )
}

// Names an unreadable credential from the OpenID4VC metadata stored alongside it, without decoding the credential
function getStoredDisplay(record: CredentialRecord): { name?: string; issuerName?: string } {
  const openId4VcMetadata = getOpenId4VcCredentialMetadata(record)
  if (!openId4VcMetadata) return {}

  return {
    name: findDisplay(openId4VcMetadata.credential.display)?.name,
    issuerName: getOpenId4VcIssuerDisplay(openId4VcMetadata).name,
  }
}

interface UnreadableCredentialRowProps {
  record: CredentialRecord
  onReadable: () => void
}

const UnreadableCredentialRow: React.FC<UnreadableCredentialRowProps> = ({ record, onReadable }) => {
  const { t } = useTranslation()

  const theme = useHekaTheme()
  const styles = useStyles(theme)

  const { agent } = useHekaAgent()
  const { removeCredentialRecord } = useCredentialRecordHelpers()

  const [connectionLabel, setConnectionLabel] = useState<string>()
  const [isRemoveModalDisplayed, setIsRemoveModalDisplayed] = useState(false)
  const [isLoading, setIsLoading] = useState(false)

  // A DIDComm credential has no stored display metadata: the issuer connection's label is the best name available
  useEffect(() => {
    if (!agent || record.type !== 'CredentialRecord' || !record.connectionId) return

    let isCurrent = true
    agent.didcomm.connections
      .findById(record.connectionId)
      .then((connection) => {
        if (isCurrent) setConnectionLabel(connection?.alias ?? connection?.theirLabel)
      })
      // Without the label the entry keeps its generic name
      .catch(() => undefined)
    return () => {
      isCurrent = false
    }
  }, [agent, record])

  const { name, issuerName = connectionLabel } = getStoredDisplay(record)
  const details = [
    issuerName,
    RECORD_FORMAT_LABELS[record.type],
    t('Credentials.ReceivedOn', { date: formatTime(record.createdAt, { shortMonth: true }) }),
  ]
    .filter(Boolean)
    .join(' · ')

  const onRemovePress = async () => {
    if (!agent) return

    setIsLoading(true)
    const isReadable = await mapCredentialRecord(record, agent).then(
      () => true,
      () => false
    )
    setIsLoading(false)

    // A record that maps now (its load may have failed only because storage could not be read) is listed again
    if (isReadable) {
      onReadable()
    } else {
      setIsRemoveModalDisplayed(true)
    }
  }

  const onRemove = async () => {
    setIsRemoveModalDisplayed(false)
    setIsLoading(true)
    try {
      await removeCredentialRecord(record)
      Toast.show({ type: ToastType.Success, text1: t('CredentialDetails.CredentialRemoved') })
    } catch (err: unknown) {
      const error = new BifoldError(t('Error.Title1032'), t('Error.Message1032'), (err as Error)?.message ?? err, 1032)
      DeviceEventEmitter.emit(EventTypes.ERROR_ADDED, error)
    } finally {
      setIsLoading(false)
    }
  }

  return (
    <View style={[styles.container, styles.unreadableContainer]}>
      <View style={styles.unreadableTextContainer}>
        <Text style={styles.credentialName}>{name ?? t('Credentials.Unreadable')}</Text>
        <Text style={styles.issuerName}>{details}</Text>
      </View>
      <IconButton
        buttonLocation={ButtonLocation.Right}
        accessibilityLabel={t('CredentialDetails.Remove')}
        testID="RemoveUnreadableCredential"
        onPress={onRemovePress}
        icon="trash-can-outline"
        iconTintColor={theme.ColorPalette.semantic.error}
      />
      <ActionWarningModal
        usage={ModalUsage.CredentialRemove}
        visible={isRemoveModalDisplayed}
        onSubmit={onRemove}
        onCancel={() => setIsRemoveModalDisplayed(false)}
      />
      {isLoading && <LoaderModal />}
    </View>
  )
}

export const CredentialList: React.FC = () => {
  const { t } = useTranslation()

  const theme = useHekaTheme()
  const { ColorPalette, Spacing } = theme
  const styles = useStyles(theme)

  const navigation = useNavigation<StackNavigationProp<NotificationStackParams>>()

  const [CredentialListOptions, CredentialEmptyList] = useServices([
    TOKENS.COMPONENT_CRED_LIST_OPTIONS,
    TOKENS.COMPONENT_CRED_EMPTY_LIST,
  ])

  const { credentials, unreadableRecords, isLoading, error, reload } = useCredentials()

  const tabBarInset = useFloatingTabBarInset()

  // Records of a provider that failed can't be counted, so the count is given only when nothing else failed
  let loadFailedMessage: string | undefined
  if (error) {
    loadFailedMessage = t('Credentials.LoadFailed')
  } else if (unreadableRecords.length > 0) {
    loadFailedMessage = t('Credentials.LoadFailedCount', { count: unreadableRecords.length })
  }

  return (
    <View style={{ flex: 1 }}>
      <FlatList
        testID="CredentialList"
        style={{ backgroundColor: ColorPalette.brand.primaryBackground }}
        contentContainerStyle={{
          marginHorizontal: Spacing.lg,
          // The tab bar floats over the list: let the last credential scroll above it
          paddingBottom: tabBarInset,
        }}
        data={credentials}
        keyExtractor={(credential) => credential.id}
        renderItem={({ item: credential, index }) => (
          <CredentialRow
            key={index}
            credentialDisplay={credential.display}
            onPress={() => navigation.navigate(BifoldScreens.CredentialDetails, { credentialId: credential as any })}
          />
        )}
        // A failed load is reported above whatever did load, never as an empty wallet
        ListHeaderComponent={
          loadFailedMessage ? (
            <>
              <Text style={styles.loadError}>{loadFailedMessage}</Text>
              {unreadableRecords.length > 0 && (
                <Text style={styles.unreadableHelp}>
                  {t('Credentials.UnreadableHelp', { count: unreadableRecords.length })}
                </Text>
              )}
              {unreadableRecords.map((record) => (
                <UnreadableCredentialRow key={record.id} record={record} onReadable={reload} />
              ))}
            </>
          ) : null
        }
        ListEmptyComponent={() => {
          if (isLoading) return <LoadingView />
          if (loadFailedMessage) return null
          return <CredentialEmptyList message={t('Credentials.EmptyList')} />
        }}
      />
      <CredentialListOptions />
    </View>
  )
}
