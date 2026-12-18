import type { DidDocument } from '@credo-ts/core'

import { parseDid, RecordNotFoundError, SdJwtVcPayload } from '@credo-ts/core'
import {
  OpenId4VciCredentialFormatProfile,
  OpenId4VcIssuanceSessionRecord,
  OpenId4VcIssuanceSessionRepository,
  OpenId4VcIssuanceSessionState,
  OpenId4VcIssuerRecord,
  OpenId4VcIssuerService,
} from '@credo-ts/openid4vc'
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common'
import { ConfigType } from '@nestjs/config'

import { TenantAgent } from 'common/agent'
import { InjectLogger, Logger } from 'common/logger'
import AgentConfig from 'config/agent'
import { MdocIssuerCaService } from 'mdoc-issuer-ca'
import { SdJwtVcIssuerService } from 'sdjwt-vc-issuer'

import { AuthInfo } from '../../common/auth'
import { resolveActiveDidDocument, selectSigningKey } from '../../common/did-registrar'
import { StatusListService } from '../../revocation/status-list/status-list.service'
import {
  TokenStatus,
  TokenStatusListService,
  TokenStatusListSignerIdentity,
} from '../../revocation/token-status-list/token-status-list.service'
import { CredentialIssuanceMetadata, IssuerMode, PinnedIssuerSigner } from '../../utils/oid4vc'

import {
  GetIssuanceSessionByQueryDto,
  OpenId4VcIssuanceSessionCreateOfferSdJwtCredentialOptions,
  OpenId4VcIssuanceSessionRecordDto,
  OpenId4VcIssuanceSessionsCreateOfferDto,
  OpenId4VcIssuanceSessionsCreateOfferResponse,
} from './dto'
import { IssuanceSessionRevocation } from './dto/issuance-session.dto'

/** States before the holder starts redeeming the offer: no credential of the session can exist yet. */
const PENDING_OFFER_STATES: readonly OpenId4VcIssuanceSessionState[] = [
  OpenId4VcIssuanceSessionState.OfferCreated,
  OpenId4VcIssuanceSessionState.OfferUriRetrieved,
]

@Injectable()
export class OpenId4VcIssuanceSessionService {
  public constructor(
    @Inject(AgentConfig.KEY) private readonly agencyConfig: ConfigType<typeof AgentConfig>,
    private readonly statusListService: StatusListService,
    private readonly tokenStatusListService: TokenStatusListService,
    @InjectLogger(OpenId4VcIssuanceSessionService)
    private readonly logger: Logger,
    private readonly mdocIssuerCaService: MdocIssuerCaService,
    private readonly sdJwtVcIssuerService: SdJwtVcIssuerService,
  ) {}

  public async offer(
    authInfo: AuthInfo,
    tenantAgent: TenantAgent,
    req: OpenId4VcIssuanceSessionsCreateOfferDto,
  ): Promise<OpenId4VcIssuanceSessionsCreateOfferResponse> {
    // The only check, for API and issuance-template callers alike; it runs before any status list entry is reserved
    for (const credential of req.credentials) {
      if (credential.format === OpenId4VciCredentialFormatProfile.SdJwtVc) assertNoStatusClaim(credential)
    }

    const issuer = await tenantAgent.openid4vc.issuer.getIssuerByIssuerId(req.publicIssuerId)

    // TODO: It is better to we move setting credential status to `credentialRequestToCredentialMapper`
    //  to change status list when credential really requested but how??
    // Only W3C VCs use the W3C bitstring list; SD-JWT VCs use IETF token status lists (below)
    const statusList = req.credentials.some((credential) => isW3cFormat(credential.format))
      ? await this.statusListService.getOrCreate(authInfo, req.publicIssuerId)
      : undefined
    let credentialIndex = statusList?.lastIndex ?? 0
    const credentialIndexes = []

    // One ledger read per issuer DID for the whole offer: it checks the deactivation and is what the key is chosen from
    const issuerDocuments = new Map<string, Promise<DidDocument | null>>()
    const issuerDocument = (did: string) => {
      let document = issuerDocuments.get(did)
      if (!document) {
        document = resolveActiveDidDocument(tenantAgent, did)
        issuerDocuments.set(did, document)
      }
      return document
    }

    // Maps credentials, adds properties, and throws errors if needed
    const mappedCredentials: Array<CredentialIssuanceMetadata> = []
    for (const credential of req.credentials) {
      const credentialSupported = issuer.credentialConfigurationsSupported[credential.credentialSupportedId]

      const isAllowedCredential = (
        this.agencyConfig.credentialsConfiguration.OpenId4VC.credentials as OpenId4VciCredentialFormatProfile[]
      ).includes(credential.format)

      if (!credentialSupported || !isAllowedCredential) {
        throw new UnprocessableEntityException(
          `Offered credentialSupportedId ${credential.credentialSupportedId} not in the issuer credential supported list or not supported by Agency now`,
        )
      }

      const supportedFormat = (credentialSupported as { format: string }).format
      if (supportedFormat !== credential.format) {
        throw new UnprocessableEntityException(
          `Format of offered credential (credentialSupportedId: ${credential.credentialSupportedId}) is ${credential.format} but expected to be ${supportedFormat}`,
        )
      }

      const isX5cSdJwt =
        credential.format === OpenId4VciCredentialFormatProfile.SdJwtVc &&
        (credential as { issuerMode?: IssuerMode }).issuerMode === 'x5c'

      // MsoMdoc and x5c SD-JWT VCs use X.509 certificates, not DIDs — skip DID resolution
      let issuerDidUrl: string | undefined
      if (credential.format !== OpenId4VciCredentialFormatProfile.MsoMdoc && !isX5cSdJwt) {
        const issuerCredential = credential as { issuer: { did: string; keyId?: string } }
        const didDocument = await issuerDocument(issuerCredential.issuer.did)
        const purposes: Array<'assertionMethod' | 'authentication'> =
          credential.format === OpenId4VciCredentialFormatProfile.SdJwtVc
            ? ['assertionMethod']
            : ['assertionMethod', 'authentication']
        const { keyId } = issuerCredential.issuer
        const selected = didDocument ? await selectSigningKey(tenantAgent, didDocument, purposes, keyId) : {}
        issuerDidUrl = selected.didUrl
        if (!issuerDidUrl) {
          const key = keyId ? `key ${keyId}` : 'key'
          throw new UnprocessableEntityException(
            selected.unusable
              ? `DID ${issuerCredential.issuer.did} has no ${key} this wallet can sign credentials with: ${selected.unusable}`
              : `DID ${issuerCredential.issuer.did} has no ${key} for signing credentials (a verification method referenced from ${purposes.join(' and ')})`,
          )
        }
      } else if (credential.format === OpenId4VciCredentialFormatProfile.MsoMdoc) {
        // Fail fast (400) if the tenant has no provisioned mdoc issuer, instead of in the credential mapper
        // when the wallet requests the credential.
        await this.mdocIssuerCaService.requireProvisioned(tenantAgent.context)
      }

      let credentialStatus: CredentialIssuanceMetadata['credentialStatus']
      let issuerSigner: PinnedIssuerSigner | undefined

      // mso_mdoc does not support revocation
      if (statusList && isW3cFormat(credential.format)) {
        // Assign the current free index (0-based), then advance
        // This keeps issued indexes within [0, size), consistent with capacity guard and per-index bound in StatusListService
        credentialIndexes.push(credentialIndex)
        credentialStatus = {
          location: this.statusListService.location(statusList.id),
          index: credentialIndex,
        }
        credentialIndex += 1
      } else if (credential.format === OpenId4VciCredentialFormatProfile.SdJwtVc && (issuerDidUrl || isX5cSdJwt)) {
        const signer = await this.resolveSdJwtSigningIdentity(tenantAgent, issuer, isX5cSdJwt, issuerDidUrl)
        // One entry per credential the wallet may request in a batch. The entries are reserved before the offer
        // exists: if creating the offer fails, they stay allocated and unused, which only costs list capacity.
        const reference = await this.tokenStatusListService.reserveIndexes(
          tenantAgent.context,
          authInfo,
          signer,
          issuer.batchCredentialIssuance?.batchSize ?? 1,
        )
        credentialStatus = {
          type: 'token-status-list',
          location: reference.uri,
          index: reference.indexes[0],
          indexes: reference.indexes,
        }
        // x5c: pin the identity the entries were allocated under (see `CredentialIssuanceMetadata.issuerSigner`).
        if (signer.signer.method === 'x5c') {
          issuerSigner = { keyId: signer.keyId, x5c: signer.signer.x5c, issuer: signer.issuer }
        }
      }

      let type: string | string[]
      if (credential.format === OpenId4VciCredentialFormatProfile.MsoMdoc) {
        type = (credentialSupported as { doctype: string }).doctype
      } else if (credential.format === OpenId4VciCredentialFormatProfile.SdJwtVc) {
        type = (credentialSupported as { vct: string }).vct
      } else {
        type = (credentialSupported as { credential_definition?: { type: string[] } }).credential_definition?.type ?? []
      }

      let credentialIssuanceMeta: CredentialIssuanceMetadata

      if (credential.format === OpenId4VciCredentialFormatProfile.MsoMdoc) {
        credentialIssuanceMeta = {
          format: credential.format,
          credentialSupportedId: credential.credentialSupportedId,
          type,
          issuer: {},
          namespaces: credential.namespaces,
        }
      } else {
        // `keyId` is resolved into `didUrl`; an x5c SD-JWT VC may come without `issuer`
        const { keyId: _keyId, ...issuer } = credential.issuer ?? {}
        credentialIssuanceMeta = {
          ...credential,
          type,
          issuer: {
            ...issuer,
            didUrl: issuerDidUrl,
          },
          credentialStatus,
          ...(issuerSigner ? { issuerSigner } : {}),
          payload: (credential as { payload?: SdJwtVcPayload }).payload,
        }
      }

      mappedCredentials.push(credentialIssuanceMeta)
    }

    // Preflight status list capacity check before the offer is created
    if (statusList && credentialIndexes.length) {
      this.statusListService.assertHasFreeIndexes(statusList, credentialIndexes.length)
    }

    const { credentialOffer, issuanceSession } = await tenantAgent.openid4vc.issuer.createCredentialOffer({
      baseUri: req.baseUri,
      credentialConfigurationIds: req.credentials.map((c) => c.credentialSupportedId),
      issuerId: req.publicIssuerId,
      preAuthorizedCodeFlowConfig: req.preAuthorizedCodeFlowConfig ?? {},
      expirationInSeconds: req.offerExpiresInSeconds,
      issuanceMetadata: {
        credentials: mappedCredentials,
      },
    })

    if (statusList && credentialIndexes.length) {
      await this.statusListService.addItems(authInfo, statusList.id, credentialIndexes)
    }

    // Entries were just reserved, so they are all valid: no need to read the lists back
    const revocable = tokenStatusListEntriesOf(mappedCredentials).length > 0
    const session = OpenId4VcIssuanceSessionRecordDto.fromOpenId4VcIssuanceSessionRecord(
      issuanceSession,
      revocable ? { revocable, revoked: false } : { revocable },
    )
    // Only the creator of the offer gets its transaction code; the session reads leave it out
    session.userPin = issuanceSession.userPin
    return { issuanceSession: session, credentialOffer }
  }

  /**
   * Find all OpenID4VC issuance sessions by query
   */
  public async getIssuanceSessionsByQuery(
    tenantAgent: TenantAgent,
    query: GetIssuanceSessionByQueryDto,
  ): Promise<OpenId4VcIssuanceSessionRecordDto[]> {
    const issuanceSessionService = tenantAgent.dependencyManager.resolve(OpenId4VcIssuerService)
    const issuanceSessions = await issuanceSessionService.findIssuanceSessionsByQuery(tenantAgent.context, {
      issuerId: query.publicIssuerId,
      preAuthorizedCode: query.preAuthorizedCode,
      state: query.state,
      credentialOfferUri: query.credentialOfferUri,
    })

    const revocation = await this.revocationOf(tenantAgent, issuanceSessions)
    return issuanceSessions.map((session) =>
      OpenId4VcIssuanceSessionRecordDto.fromOpenId4VcIssuanceSessionRecord(session, revocation.get(session.id)),
    )
  }

  /**
   * Get an OpenID4VC issuance session by issuance session id
   */
  public async getIssuanceSession(
    tenantAgent: TenantAgent,
    issuanceSessionId: string,
  ): Promise<OpenId4VcIssuanceSessionRecordDto> {
    const issuanceSession = await tenantAgent.openid4vc.issuer.getIssuanceSessionById(issuanceSessionId)

    const revocation = await this.revocationOf(tenantAgent, [issuanceSession])
    return OpenId4VcIssuanceSessionRecordDto.fromOpenId4VcIssuanceSessionRecord(
      issuanceSession,
      revocation.get(issuanceSession.id),
    )
  }

  /**
   * Delete an OpenID4VC issuance session by id.
   *
   * The session holds the only reference to the token status list entries of its SD-JWT VCs, so a session whose
   * credentials may have been issued (the holder got past the offer) is deleted only once every entry is invalid
   * (or its list is gone): otherwise the credentials could never be revoked again. Pending offers are deleted freely.
   */
  public async deleteIssuanceSession(tenantAgent: TenantAgent, issuanceSessionId: string): Promise<void> {
    let issuanceSession
    try {
      issuanceSession = await tenantAgent.openid4vc.issuer.getIssuanceSessionById(issuanceSessionId)
    } catch (error) {
      // Credo's RecordNotFoundError would otherwise surface as a 500
      if (error instanceof RecordNotFoundError) throw new NotFoundException('Issuance session not found')
      throw error
    }

    const tokenStatusEntries = tokenStatusListEntriesOf(
      issuanceSession.issuanceMetadata?.credentials as CredentialIssuanceMetadata[] | undefined,
    )
    if (tokenStatusEntries.length && !PENDING_OFFER_STATES.includes(issuanceSession.state)) {
      // A failed read propagates: never delete a session whose credentials might still be valid
      const statuses = await this.tokenStatusListService.getStatuses(tenantAgent.context, tokenStatusEntries)
      const unrevoked = tokenStatusEntries.some(
        ({ id }) => statuses.get(id)?.some((status) => status !== TokenStatus.Invalid) ?? false,
      )
      if (unrevoked) {
        throw new ConflictException(
          'Revoke the issued SD-JWT VC before deleting its issuance session: without the session it cannot be revoked',
        )
      }
    }

    const issuanceSessionRepository = tenantAgent.dependencyManager.resolve(OpenId4VcIssuanceSessionRepository)
    await issuanceSessionRepository.deleteById(tenantAgent.context, issuanceSessionId)
  }

  /**
   * Revoke an OpenID4VC credential
   */
  public async revokeIssuanceSession(
    authInfo: AuthInfo,
    tenantAgent: TenantAgent,
    issuanceSessionId: string,
  ): Promise<void> {
    let issuanceSession
    try {
      issuanceSession = await tenantAgent.openid4vc.issuer.getIssuanceSessionById(issuanceSessionId)
    } catch (error) {
      // Credo's RecordNotFoundError would otherwise surface as a 500
      if (error instanceof RecordNotFoundError) throw new NotFoundException('Issuance session not found')
      throw error
    }

    const credentials = issuanceSession.issuanceMetadata?.credentials as CredentialIssuanceMetadata[] | undefined

    // SD-JWT VCs: every entry of the session (a batch holds one entry per holder key) is revoked together
    const tokenStatusEntries = tokenStatusListEntriesOf(credentials)
    if (tokenStatusEntries.length) {
      // One transaction over all of the session's lists: the "already revoked" check and the update share the
      // lists' row locks, so of concurrent revokes exactly one changes anything; a missing list is a 404.
      const changed = await this.tokenStatusListService.setEntryStatuses(
        tenantAgent.context,
        tokenStatusEntries,
        TokenStatus.Invalid,
      )
      if (!changed) throw new ConflictException('Credential is already revoked')
      return
    }

    const credential = credentials?.[0]
    if (!credential?.credentialStatus) throw new BadRequestException('Credential format does not support revocation')

    const statusListId = credential.credentialStatus.location.split('/')?.pop()
    if (!statusListId) throw new BadRequestException('Credential format does not support revocation')

    await this.statusListService.updateItems(authInfo, statusListId, {
      indexes: [credential.credentialStatus.index],
      revoked: true,
    })
  }

  /**
   * `revocable` / `revoked` of each session, read from the token status lists with one query. Sessions without
   * token status list entries (W3C VCs, mDoc, SD-JWT VCs issued before status lists) are not revocable. A failed
   * read does not fail the request: the sessions stay revocable with an unknown `revoked`.
   */
  private async revocationOf(
    tenantAgent: TenantAgent,
    sessions: OpenId4VcIssuanceSessionRecord[],
  ): Promise<Map<string, IssuanceSessionRevocation>> {
    const entriesBySession = new Map(
      sessions.map((session) => [
        session.id,
        tokenStatusListEntriesOf(session.issuanceMetadata?.credentials as CredentialIssuanceMetadata[] | undefined),
      ]),
    )
    const allEntries = [...entriesBySession.values()].flat()
    const result = new Map<string, IssuanceSessionRevocation>()

    let statuses: Map<string, number[]> | undefined
    if (allEntries.length) {
      try {
        statuses = await this.tokenStatusListService.getStatuses(tenantAgent.context, allEntries)
      } catch {
        const statusListIds = [...new Set(allEntries.map(({ id }) => id))]
        this.logger.warn({ statusListIds }, 'Could not read token status lists')
      }
    }

    // Statuses come back concatenated per list id, in the order of `allEntries`: index them by (list, entry)
    const statusOf = new Map<string, number>()
    if (statuses) {
      const offsets = new Map<string, number>()
      for (const { id, indexes } of allEntries) {
        const listStatuses = statuses.get(id)
        if (!listStatuses) continue
        const offset = offsets.get(id) ?? 0
        indexes.forEach((idx, position) => statusOf.set(`${id}#${idx}`, listStatuses[offset + position]))
        offsets.set(id, offset + indexes.length)
      }
    }

    for (const [sessionId, entries] of entriesBySession) {
      if (!entries.length) {
        result.set(sessionId, { revocable: false })
      } else if (!statuses) {
        result.set(sessionId, { revocable: true })
      } else if (entries.some(({ id }) => !statuses.has(id))) {
        result.set(sessionId, { revocable: false })
      } else {
        const revoked = entries.every(({ id, indexes }) =>
          indexes.every((idx) => statusOf.get(`${id}#${idx}`) === TokenStatus.Invalid),
        )
        result.set(sessionId, { revocable: true, revoked })
      }
    }
    return result
  }

  /**
   * The key Credo will sign this SD-JWT VC with, as the status-list signer: Credo verifies a status list with
   * the credential's issuer key only. x5c: the leaf of this issuer, whose `iss` is the issuer's credential issuer
   * identifier. DID: resolved exactly as Credo resolves it for signing (`resolveSigningPublicJwkFromDidUrl`),
   * legacy key id fallback included.
   */
  private async resolveSdJwtSigningIdentity(
    tenantAgent: TenantAgent,
    issuer: OpenId4VcIssuerRecord,
    isX5c: boolean,
    issuerDidUrl: string | undefined,
  ): Promise<TokenStatusListSignerIdentity> {
    if (isX5c) {
      const { credentialIssuer } = await tenantAgent.dependencyManager
        .resolve(OpenId4VcIssuerService)
        .getIssuerMetadata(tenantAgent.context, issuer)
      const { certificateChain, issuerUrl } = await this.sdJwtVcIssuerService.loadIssuerCertificateChain(
        tenantAgent.context,
        credentialIssuer.credential_issuer,
      )
      const leafJwk = certificateChain[0].publicJwk
      if (!leafJwk.hasKeyId)
        throw new UnprocessableEntityException('SD-JWT VC issuer certificate has no signing key bound')
      return {
        issuer: issuerUrl,
        keyId: leafJwk.keyId,
        signer: { method: 'x5c', x5c: certificateChain.map((certificate) => certificate.toString('base64')) },
      }
    }

    if (!issuerDidUrl) throw new UnprocessableEntityException('SD-JWT VC issuer DID is missing')
    let keyId: string
    try {
      const { publicJwk } = await tenantAgent.dids.resolveVerificationMethodFromCreatedDidRecord(issuerDidUrl)
      keyId = publicJwk.keyId
    } catch (error) {
      if (error instanceof RecordNotFoundError) {
        throw new UnprocessableEntityException('Issuer DID is not controlled by this wallet')
      }
      throw error
    }
    return { issuer: parseDid(issuerDidUrl).did, keyId, signer: { method: 'did', kid: issuerDidUrl } }
  }
}

/** `status` is the issuer's token status list reference: never user-supplied, never selectively disclosable. */
function assertNoStatusClaim(credential: OpenId4VcIssuanceSessionCreateOfferSdJwtCredentialOptions): void {
  if (credential.payload && Object.prototype.hasOwnProperty.call(credential.payload, 'status')) {
    throw new BadRequestException('`status` is set by the issuer')
  }
  if (credential.disclosureFrame?._sd?.includes('status')) {
    throw new BadRequestException('`status` is set by the issuer and cannot be selectively disclosed')
  }
}

function isW3cFormat(format: OpenId4VciCredentialFormatProfile): boolean {
  return (
    format === OpenId4VciCredentialFormatProfile.JwtVcJson ||
    format === OpenId4VciCredentialFormatProfile.JwtVcJsonLd ||
    format === OpenId4VciCredentialFormatProfile.LdpVc
  )
}

/** The token status list entries of a session's credentials, grouped by list id (the last segment of `location`). */
function tokenStatusListEntriesOf(
  credentials: CredentialIssuanceMetadata[] | undefined,
): Array<{ id: string; indexes: number[] }> {
  const byList = new Map<string, number[]>()
  for (const { credentialStatus } of credentials ?? []) {
    if (credentialStatus?.type !== 'token-status-list') continue
    const id = credentialStatus.location.split('/').pop()
    if (!id) continue
    const indexes = credentialStatus.indexes ?? [credentialStatus.index]
    byList.set(id, [...new Set([...(byList.get(id) ?? []), ...indexes])])
  }
  return [...byList].map(([id, indexes]) => ({ id, indexes }))
}
