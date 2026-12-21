import { getCredentialIdentifiers } from '@bifold/core'
import { i18n } from '@bifold/core/src/localization'
import { BrandingOverlay } from '@bifold/oca'
import { Attribute, BrandingOverlayType, CredentialOverlay, RemoteOCABundleResolver } from '@bifold/oca/build/legacy'
import { AnonCredsCredentialMetadataKey } from '@credo-ts/anoncreds'
import { Mdoc } from '@credo-ts/core'
import {
  DidCommConnectionRecord,
  DidCommCredentialExchangeRecord,
  DidCommCredentialPreviewAttribute,
} from '@credo-ts/didcomm'
import { getHostNameFromUrl, sanitizeString } from '@heka-wallet/shared'

import { agencyProviderURL, fallbackDisplay } from '../../config'
import { HekaWalletAgent } from '../../utils/agent'
import { OpenId4VcCredentialMetadata } from '../metadata'
import {
  CredentialDisplay,
  CredentialIssuerDisplay,
  JffW3cCredentialJson,
  PresentationFields,
  W3cCredentialJson,
} from '../types'

import { humanizeAttributeName } from './humanize'
import { getAttributesAndMetadataForMdocPayload } from './mdoc'
import { getAttributesAndMetadataForSdJwtPayload } from './sd-jwt'
import { parseCredentialName } from './utils'

const UNKNOWN_CREDENTIAL_LABEL = 'Unknown credential'
const UNKNOWN_ISSUER_LABEL = 'Unknown issuer'

// The remote OCA bundle source is checked for updates once per app run.
// The check has no timeout of its own and may hang for minutes if the host is unreachable,
// so rendering waits for it only for a short time and then falls back to the default branding.
const OCA_UPDATE_CHECK_TIMEOUT_MS = 3000

let ocaBundleResolver: RemoteOCABundleResolver | undefined
let ocaUpdateCheck: Promise<void> | undefined

function getOcaBundleResolver(): RemoteOCABundleResolver {
  if (!ocaBundleResolver) {
    ocaBundleResolver = new RemoteOCABundleResolver(`${agencyProviderURL}/oca`, {
      language: i18n.language,
      brandingOverlayType: BrandingOverlayType.Branding10,
    })
  }

  return ocaBundleResolver
}

async function waitForOcaUpdateCheck(bundleResolver: RemoteOCABundleResolver): Promise<void> {
  if (!ocaUpdateCheck) {
    // A failed check is not critical: credentials are then shown with the default branding
    ocaUpdateCheck = bundleResolver.checkForUpdates().catch(() => undefined)
  }

  let timeoutId: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<void>((resolve) => {
    timeoutId = setTimeout(resolve, OCA_UPDATE_CHECK_TIMEOUT_MS)
  })

  try {
    await Promise.race([ocaUpdateCheck, timeout])
  } finally {
    clearTimeout(timeoutId)
  }
}

export function getSdJwtCredentialDisplay(
  credentialPayload: Record<string, unknown>,
  openId4VcMetadata?: OpenId4VcCredentialMetadata | null
): CredentialDisplay {
  const credentialDisplay: Partial<CredentialDisplay> = {}

  if (openId4VcMetadata) {
    const openidCredentialDisplay = findDisplay(openId4VcMetadata.credential.display)

    if (openidCredentialDisplay) {
      credentialDisplay.name = openidCredentialDisplay.name
      credentialDisplay.description = openidCredentialDisplay.description
      credentialDisplay.textColor = openidCredentialDisplay.text_color
      credentialDisplay.backgroundColor = openidCredentialDisplay.background_color

      if (openidCredentialDisplay.logo) {
        credentialDisplay.logo = {
          url: getImageInfoLogoUrl(openidCredentialDisplay.logo),
          altText: openidCredentialDisplay.logo.alt_text,
        }
      }
    }
  }

  // If there's no name for the credential, we extract it from the last type
  // and sanitize it. This is not optimal. But provides at least something.
  if (!credentialDisplay.name && typeof credentialPayload.vct === 'string') {
    credentialDisplay.name = sanitizeString(credentialPayload.vct)
  }

  const issuerDisplay = getOpenId4VcIssuerDisplay(openId4VcMetadata)

  // Use background color fallback
  if (!credentialDisplay.backgroundColor) {
    credentialDisplay.backgroundColor = issuerDisplay.backgroundColor ?? fallbackDisplay.credential.color
  }

  if (!credentialDisplay.logo) {
    credentialDisplay.logo = {
      url: issuerDisplay.logo?.url ?? fallbackDisplay.credential.logo,
    }
  }

  if (!issuerDisplay.logo) {
    issuerDisplay.logo = {
      url: fallbackDisplay.issuer.logo,
    }
  }

  if (!issuerDisplay.backgroundColor) {
    issuerDisplay.backgroundColor = fallbackDisplay.issuer.color
  }

  return {
    ...credentialDisplay,
    // Last fallback, if there's really no name for the credential, we use a generic name
    name: credentialDisplay.name ?? UNKNOWN_CREDENTIAL_LABEL,
    attributes: getAttributesAndMetadataForSdJwtPayload(credentialPayload).attributes,
    issuer: issuerDisplay,
  }
}

export function getW3cCredentialDisplay(
  credential: W3cCredentialJson,
  openId4VcMetadata?: OpenId4VcCredentialMetadata | null
): CredentialDisplay {
  const credentialDisplay: Partial<CredentialDisplay> = {}

  if (openId4VcMetadata) {
    const openidCredentialDisplay = findDisplay(openId4VcMetadata.credential.display)

    if (openidCredentialDisplay) {
      credentialDisplay.name = openidCredentialDisplay.name
      credentialDisplay.description = openidCredentialDisplay.description
      credentialDisplay.textColor = openidCredentialDisplay.text_color
      credentialDisplay.backgroundColor = openidCredentialDisplay.background_color

      if (openidCredentialDisplay.logo) {
        credentialDisplay.logo = {
          url: getImageInfoLogoUrl(openidCredentialDisplay.logo),
          altText: openidCredentialDisplay.logo.alt_text,
        }
      }
    }
  }

  // If openid metadata is not available, try to extract display metadata from the credential based on JFF metadata
  const jffCredential = credential as JffW3cCredentialJson

  if (!credentialDisplay.name) {
    credentialDisplay.name = jffCredential.name
  }

  // If there's no name for the credential, we extract it from the last type (at least something)
  if (!credentialDisplay.name && jffCredential.type.length > 1) {
    const lastType = jffCredential.type[jffCredential.type.length - 1]
    if (lastType && !lastType.startsWith('http')) {
      credentialDisplay.name = sanitizeString(lastType)
    }
  }

  const issuerDisplay = getW3cIssuerDisplay(credential, openId4VcMetadata)

  // Use background color fallbacks (JFF credential or generated color)
  if (!credentialDisplay.backgroundColor) {
    credentialDisplay.backgroundColor =
      jffCredential.credentialBranding?.backgroundColor ??
      issuerDisplay.backgroundColor ??
      fallbackDisplay.credential.color
  }

  if (!credentialDisplay.logo) {
    credentialDisplay.logo = {
      url: issuerDisplay.logo?.url ?? fallbackDisplay.credential.logo,
    }
  }

  if (!issuerDisplay.logo) {
    issuerDisplay.logo = {
      url: fallbackDisplay.issuer.logo,
    }
  }

  if (!issuerDisplay.backgroundColor) {
    issuerDisplay.backgroundColor = fallbackDisplay.issuer.color
  }

  // FIXME: Support credential with multiple subjects
  const credentialSubject = Array.isArray(credential.credentialSubject)
    ? (credential.credentialSubject[0] ?? {})
    : credential.credentialSubject

  const attributes = Object.keys(credentialSubject).map((key) => {
    let value = credentialSubject[key] as any

    if (typeof value !== 'string' && typeof value !== 'number') {
      value = JSON.stringify(value)
    }

    return new Attribute({ name: humanizeAttributeName(key), value })
  })

  return {
    ...credentialDisplay,
    name: credentialDisplay.name ?? UNKNOWN_CREDENTIAL_LABEL,
    attributes,
    issuer: issuerDisplay,
  }
}

export function getMdocCredentialDisplay(
  mdocInstance: Mdoc,
  openId4VcMetadata?: OpenId4VcCredentialMetadata | null
): CredentialDisplay {
  const credentialDisplay: Partial<CredentialDisplay> = {}

  if (openId4VcMetadata) {
    const openidCredentialDisplay = findDisplay(openId4VcMetadata.credential.display)

    if (openidCredentialDisplay) {
      credentialDisplay.name = openidCredentialDisplay.name
      credentialDisplay.description = openidCredentialDisplay.description
      credentialDisplay.textColor = openidCredentialDisplay.text_color
      credentialDisplay.backgroundColor = openidCredentialDisplay.background_color

      if (openidCredentialDisplay.background_image) {
        credentialDisplay.backgroundImage = {
          url: getImageInfoLogoUrl(openidCredentialDisplay.background_image),
          altText: openidCredentialDisplay.background_image.alt_text as string,
        }
      }

      if (openidCredentialDisplay.logo) {
        credentialDisplay.logo = {
          url: getImageInfoLogoUrl(openidCredentialDisplay.logo),
          altText: openidCredentialDisplay.logo.alt_text,
        }
      }
    }
  }

  const issuerDisplay = getOpenId4VcIssuerDisplay(openId4VcMetadata)

  // Use background color fallback
  if (!credentialDisplay.backgroundColor) {
    credentialDisplay.backgroundColor = issuerDisplay.backgroundColor ?? fallbackDisplay.credential.color
  }

  if (!credentialDisplay.logo) {
    credentialDisplay.logo = {
      url: issuerDisplay.logo?.url ?? fallbackDisplay.credential.logo,
    }
  }

  if (!issuerDisplay.logo) {
    issuerDisplay.logo = {
      url: fallbackDisplay.issuer.logo,
    }
  }

  if (!issuerDisplay.backgroundColor) {
    issuerDisplay.backgroundColor = fallbackDisplay.issuer.color
  }

  const { attributes } = getAttributesAndMetadataForMdocPayload(mdocInstance.issuerSignedNamespaces, mdocInstance)

  return {
    ...credentialDisplay,
    name: credentialDisplay.name ?? mdocInstance.docType,
    attributes,
    issuer: issuerDisplay,
  }
}

export async function resolveOverlay(
  credentialRecord: DidCommCredentialExchangeRecord,
  connection?: DidCommConnectionRecord | null
) {
  const credentialIdentifiers = getCredentialIdentifiers(credentialRecord)

  const resolverParams = {
    identifiers: credentialIdentifiers,
    attributes: credentialRecord.credentialAttributes,
    meta: {
      credConnectionId: credentialRecord.connectionId,
      alias: connection?.alias ?? connection?.theirLabel ?? UNKNOWN_ISSUER_LABEL,
    },
    language: i18n.language,
  }

  const bundleResolver = getOcaBundleResolver()

  await waitForOcaUpdateCheck(bundleResolver)

  return (await bundleResolver.resolveAllBundles(resolverParams)) as CredentialOverlay<BrandingOverlay>
}

export async function getAnoncredsCredentialDisplay(
  credentialRecord: DidCommCredentialExchangeRecord,
  agent: HekaWalletAgent
): Promise<CredentialDisplay> {
  const issuerConnection = await agent.didcomm.connections.findById(credentialRecord.connectionId ?? '')

  const offerMessage = await agent.didcomm.credentials.findOfferMessage(credentialRecord.id)
  const comment = offerMessage?.comment

  // Metadata is empty for not yet accepted credentials - need to populate manually
  if (!credentialRecord.metadata.get(AnonCredsCredentialMetadataKey) || !credentialRecord.credentialAttributes) {
    const formatData = await agent.didcomm.credentials.getFormatData(credentialRecord.id)
    const { offer, offerAttributes } = formatData

    const anoncredsOfferData = offer?.anoncreds ?? offer?.indy

    if (anoncredsOfferData) {
      credentialRecord.metadata.add(AnonCredsCredentialMetadataKey, {
        schemaId: anoncredsOfferData.schema_id,
        credentialDefinitionId: anoncredsOfferData.cred_def_id,
      })
    } else if (offer?.dataIntegrity) {
      credentialRecord.metadata.add(AnonCredsCredentialMetadataKey, {
        // @ts-expect-error - 'dataIntegrity' object has incorrect type (camel case instead of actual snake case)
        credentialDefinitionId: offer?.dataIntegrity?.binding_method?.anoncreds_link_secret?.cred_def_id,
        // @ts-expect-error - same as above
        schemaId: offer?.dataIntegrity?.binding_method?.anoncreds_link_secret?.schema_id,
      })
    }

    if (offerAttributes) {
      credentialRecord.credentialAttributes = [
        ...offerAttributes.map((item) => new DidCommCredentialPreviewAttribute(item)),
      ]
    }
  }

  const credentialIdentifiers = getCredentialIdentifiers(credentialRecord)

  const bundleOverlay = await resolveOverlay(credentialRecord, issuerConnection)

  const presentationFields: PresentationFields = {
    primary: bundleOverlay.presentationFields?.find(
      (field) => field.name === bundleOverlay.brandingOverlay?.primaryAttribute
    ),
    secondary: bundleOverlay.presentationFields?.find(
      (field) => field.name === bundleOverlay.brandingOverlay?.primaryAttribute
    ),
  }

  // We need to parse credential name separately from 'bundleOverlay' to properly support qualified DIDs and non-Indy methods
  const credentialName = parseCredentialName(
    credentialIdentifiers.credentialDefinitionId,
    credentialIdentifiers.schemaId,
    comment
  )

  return {
    name: credentialName,
    attributes: credentialRecord.credentialAttributes ?? [],
    backgroundColor: bundleOverlay.brandingOverlay?.primaryBackgroundColor ?? fallbackDisplay.credential.color,
    watermark: bundleOverlay.metaOverlay?.watermark,
    logo: { url: bundleOverlay.brandingOverlay?.logo ?? issuerConnection?.imageUrl ?? fallbackDisplay.issuer.logo },
    flaggedAttributeNames: (bundleOverlay as any).bundle.bundle.flaggedAttributes.map((attr: any) => attr.name),
    presentationFields,
    isRevoked: !!credentialRecord.revocationNotification,
    issuer: {
      name: bundleOverlay.metaOverlay?.issuer ?? credentialRecord.connectionId ?? UNKNOWN_ISSUER_LABEL,
      logo: { url: issuerConnection?.imageUrl ?? fallbackDisplay.issuer.logo },
      backgroundColor: fallbackDisplay.issuer.color,
    },
    locale: i18n.language,
  }
}

export function findDisplay<Display extends { locale?: string }>(display?: Display[]): Display | undefined {
  if (!display) return undefined

  let item = display.find((d) => d.locale?.startsWith('en-'))
  if (!item) item = display.find((d) => !d.locale)
  if (!item) item = display[0]

  return item
}

function getImageInfoLogoUrl(logo: { url?: string; uri?: string | URL; alt_text?: string }): string | undefined {
  return logo.url ?? (logo.uri != null ? String(logo.uri) : undefined)
}

function getW3cIssuerDisplay(
  credential: W3cCredentialJson,
  openId4VcMetadata?: OpenId4VcCredentialMetadata | null
): CredentialIssuerDisplay {
  const issuerDisplay: Partial<CredentialIssuerDisplay> = getOpenId4VcIssuerDisplay(openId4VcMetadata)

  // If openid metadata is not available, try to extract display metadata from the credential based on JFF metadata
  const jffCredential = credential as JffW3cCredentialJson
  const issuerJson = typeof jffCredential.issuer === 'string' ? undefined : jffCredential.issuer

  // Issuer Display from JFF
  if (!issuerDisplay.logo || !issuerDisplay.logo.url) {
    if (issuerJson?.logoUrl) {
      issuerDisplay.logo = {
        url: issuerJson?.logoUrl,
      }
    } else if (issuerJson?.image) {
      issuerDisplay.logo = {
        url: typeof issuerJson.image === 'string' ? issuerJson.image : issuerJson.image.id,
      }
    }
  }

  // Issuer name from JFF
  if (!issuerDisplay.name) {
    issuerDisplay.name = issuerJson?.name
  }

  // Last fallback: use issuer id from openid4vc
  if (!issuerDisplay.name && openId4VcMetadata?.issuer.id) {
    issuerDisplay.name = getHostNameFromUrl(openId4VcMetadata.issuer.id)
  }

  return {
    ...issuerDisplay,
    name: issuerDisplay.name ?? UNKNOWN_ISSUER_LABEL,
  }
}

export function getOpenId4VcIssuerDisplay(
  openId4VcMetadata?: OpenId4VcCredentialMetadata | null
): CredentialIssuerDisplay {
  const issuerDisplay: Partial<CredentialIssuerDisplay> = {}

  // Try to extract from openid metadata first
  if (openId4VcMetadata) {
    const openidIssuerDisplay = findDisplay(openId4VcMetadata.issuer.display)

    if (openidIssuerDisplay) {
      issuerDisplay.name = openidIssuerDisplay.name
      issuerDisplay.backgroundColor = openidIssuerDisplay.background_color as string

      if (openidIssuerDisplay.logo) {
        issuerDisplay.logo = {
          url: getImageInfoLogoUrl(openidIssuerDisplay.logo),
          altText: openidIssuerDisplay.logo?.alt_text,
        }
      }
    }

    // If the credentialDisplay contains a logo, and the issuerDisplay does not, use the logo from the credentialDisplay
    const openidCredentialDisplay = findDisplay(openId4VcMetadata.credential.display)
    if (openidCredentialDisplay && !issuerDisplay.logo && openidCredentialDisplay.logo) {
      issuerDisplay.logo = {
        url: getImageInfoLogoUrl(openidCredentialDisplay.logo),
        altText: openidCredentialDisplay.logo?.alt_text,
      }
    }
  }

  // Last fallback: use issuer id from openid4vc
  if (!issuerDisplay.name && openId4VcMetadata?.issuer.id) {
    issuerDisplay.name = getHostNameFromUrl(openId4VcMetadata.issuer.id)
  }

  return {
    ...issuerDisplay,
    name: issuerDisplay.name ?? UNKNOWN_ISSUER_LABEL,
  }
}
