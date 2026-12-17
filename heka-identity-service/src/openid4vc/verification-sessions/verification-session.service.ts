import type { W3cJwtVerifiablePresentation, X509Certificate } from '@credo-ts/core'
import type { OpenId4VcJwtIssuerDid } from '@credo-ts/openid4vc'

import {
  asArray,
  ClaimFormat,
  MdocDeviceResponse,
  SdJwtVc,
  VerifiablePresentation,
  W3cCredentialSubject,
} from '@credo-ts/core'
import { OpenId4VcVerificationSessionRepository, OpenId4VcVerificationSessionState } from '@credo-ts/openid4vc'
import { Injectable, InternalServerErrorException, UnprocessableEntityException } from '@nestjs/common'

import { TenantAgent } from 'common/agent'
import { resolveActiveDidDocument, selectSigningKey } from 'common/did-registrar'
import { X509SignerService } from 'x509-signing'

import {
  OpenId4VcVerificationSessionCreateRequestDto,
  OpenId4VcVerificationSessionCreateRequestResponse,
  GetVerificationSessionByQueryDto,
  OpenId4VcVerificationSessionRecordDto,
  PresentedCredentialDto,
} from './dto'

type VerifiedPresentationResult = Pick<
  OpenId4VcVerificationSessionRecordDto,
  'sharedAttributes' | 'presentedCredentials'
>

@Injectable()
export class OpenId4VcVerificationSessionService {
  public constructor(private readonly x509SignerService: X509SignerService) {}

  /**
   * Create a Verification Sessions request
   */
  public async createRequest(
    tenantAgent: TenantAgent,
    req: OpenId4VcVerificationSessionCreateRequestDto,
  ): Promise<OpenId4VcVerificationSessionCreateRequestResponse> {
    if (!req.presentationExchange && !req.dcql) {
      throw new UnprocessableEntityException('Either presentationExchange or dcql must be provided')
    }

    const isDcApi = req.responseMode === 'dc_api' || req.responseMode === 'dc_api.jwt'

    const signer = req.requestSigner
    let requestSigner:
      | OpenId4VcJwtIssuerDid
      | { method: 'x5c'; x5c: X509Certificate[]; clientIdPrefix: 'x509_hash' | 'x509_san_dns' }
      | { method: 'none' }
    if (signer?.method === 'x5c') {
      // Sign with the tenant's X.509 signer: resolve the explicit certificateId,
      // else the tenant default for the prefix. Throws if none is provisioned (no silent provisioning).
      // A signer named by id is used with its own prefix unless the request names one
      const clientIdPrefix =
        signer.clientIdPrefix ??
        (signer.certificateId
          ? (await this.x509SignerService.get(tenantAgent, signer.certificateId)).clientIdPrefix
          : 'x509_hash')
      const certificate = await this.x509SignerService.loadSigningCertificate(tenantAgent, {
        clientIdPrefix,
        certificateId: signer.certificateId,
      })
      requestSigner = { method: 'x5c', x5c: [certificate], clientIdPrefix }
    } else if (signer?.method === 'none' && !isDcApi) {
      throw new UnprocessableEntityException(
        'requestSigner.method "none" (an unsigned request) is allowed only with the dc_api and dc_api.jwt response modes',
      )
    } else if (isDcApi && !signer?.did) {
      requestSigner = { method: 'none' }
    } else {
      if (!signer?.did) {
        throw new UnprocessableEntityException('requestSigner.did is required')
      }
      // One ledger read: the deactivation check, and the document the key is chosen from
      const didDocument = await resolveActiveDidDocument(tenantAgent, signer.did)
      // Wallets accept a signed request only from an `authentication` key
      const { keyId } = signer
      const selected = didDocument ? await selectSigningKey(tenantAgent, didDocument, ['authentication'], keyId) : {}
      const didUrl = selected.didUrl
      if (!didUrl) {
        const key = keyId ? `key ${keyId}` : 'key'
        throw new UnprocessableEntityException(
          selected.unusable
            ? `DID ${signer.did} has no ${key} this wallet can sign requests with: ${selected.unusable}`
            : `DID ${signer.did} has no ${key} for signing requests (a verification method referenced from authentication)`,
        )
      }
      requestSigner = { method: 'did', didUrl }
    }

    const { authorizationRequest, verificationSession, authorizationRequestObject } =
      await tenantAgent.openid4vc.verifier.createAuthorizationRequest({
        requestSigner,
        verifierId: req.publicVerifierId,
        presentationExchange: req.presentationExchange,
        dcql: req.dcql,
        version: req.version ?? (req.dcql ? 'v1' : 'v1.draft21'),
        responseMode: req.responseMode,
        expectedOrigins: isDcApi && requestSigner.method === 'none' ? undefined : req.expectedOrigins,
      })

    return {
      verificationSession:
        OpenId4VcVerificationSessionRecordDto.fromOpenId4VcVerificationSessionRecord(verificationSession),
      authorizationRequest,
      authorizationRequestObject: isDcApi ? authorizationRequestObject : undefined,
    }
  }

  /**
   * Find all OpenID4VC verification sessions by query
   */
  public async getVerificationSessionsByQuery(
    tenantAgent: TenantAgent,
    query: GetVerificationSessionByQueryDto,
  ): Promise<OpenId4VcVerificationSessionRecordDto[]> {
    const verificationSessionRepository = tenantAgent.dependencyManager.resolve(OpenId4VcVerificationSessionRepository)
    const verificationSessions = await verificationSessionRepository.findByQuery(tenantAgent.context, {
      nonce: query.nonce,
      verifierId: query.publicVerifierId,
      authorizationRequestUri: query.authorizationRequestUri,
      state: query.state,
      payloadState: query.payloadState,
    })

    return verificationSessions.map((session) =>
      OpenId4VcVerificationSessionRecordDto.fromOpenId4VcVerificationSessionRecord(session),
    )
  }

  /**
   * Get an OpenID4VC verification session by verification session id
   */
  public async getVerificationSession(
    tenantAgent: TenantAgent,
    verificationSessionId: string,
  ): Promise<OpenId4VcVerificationSessionRecordDto> {
    const verificationSessionRepository = tenantAgent.dependencyManager.resolve(OpenId4VcVerificationSessionRepository)
    const verificationSessionRecord = await verificationSessionRepository.getById(
      tenantAgent.context,
      verificationSessionId,
    )

    let presentation: VerifiedPresentationResult | undefined = undefined

    if (verificationSessionRecord.state === OpenId4VcVerificationSessionState.ResponseVerified) {
      presentation = await this.getPresentationResult(tenantAgent, verificationSessionId)
    }

    return OpenId4VcVerificationSessionRecordDto.fromOpenId4VcVerificationSessionRecord(
      verificationSessionRecord,
      presentation,
    )
  }

  /**
   * Resolve the disclosed attributes (of the first presentation) and the presented credentials of a verified
   * authorization response, supporting both Presentation Exchange and DCQL presentations across SD-JWT, JWT VC
   * and mdoc.
   */
  private async getPresentationResult(
    tenantAgent: TenantAgent,
    verificationSessionId: string,
  ): Promise<VerifiedPresentationResult> {
    const verifiedAuthorizationResponse =
      await tenantAgent.openid4vc.verifier.getVerifiedAuthorizationResponse(verificationSessionId)

    if (verifiedAuthorizationResponse.presentationExchange?.presentations?.length) {
      const { presentations } = verifiedAuthorizationResponse.presentationExchange
      return {
        sharedAttributes: OpenId4VcVerificationSessionService.extractAttributesFromPresentation(presentations[0]),
        presentedCredentials: presentations.flatMap((presentation) =>
          OpenId4VcVerificationSessionService.describePresentedCredentials(presentation),
        ),
      }
    } else if (verifiedAuthorizationResponse.dcql?.presentations) {
      const { presentations } = verifiedAuthorizationResponse.dcql
      const presentationEntries = Object.values(presentations)[0]
      return {
        sharedAttributes: presentationEntries.length
          ? OpenId4VcVerificationSessionService.extractAttributesFromPresentation(presentationEntries[0])
          : undefined,
        presentedCredentials: Object.entries(presentations).flatMap(([credentialQueryId, queryPresentations]) =>
          queryPresentations.flatMap((presentation) =>
            OpenId4VcVerificationSessionService.describePresentedCredentials(presentation, credentialQueryId),
          ),
        ),
      }
    } else {
      throw new InternalServerErrorException('Presentation is missing')
    }
  }

  /**
   * Verify a DC API authorization response submitted by the browser.
   * Used when responseMode is dc_api or dc_api.jwt — the wallet returns
   * the VP token to the browser, which forwards it here for verification.
   */
  public async verifyDcApiResponse(
    tenantAgent: TenantAgent,
    verificationSessionId: string,
    authorizationResponse: Record<string, unknown>,
    origin: string,
  ): Promise<OpenId4VcVerificationSessionRecordDto> {
    const { verificationSession } = await tenantAgent.openid4vc.verifier.verifyAuthorizationResponse({
      verificationSessionId,
      authorizationResponse,
      origin,
    })

    let presentation: VerifiedPresentationResult | undefined = undefined
    if (verificationSession.state === OpenId4VcVerificationSessionState.ResponseVerified) {
      presentation = await this.getPresentationResult(tenantAgent, verificationSessionId)
    }

    return OpenId4VcVerificationSessionRecordDto.fromOpenId4VcVerificationSessionRecord(
      verificationSession,
      presentation,
    )
  }

  /**
   * Delete an OpenID4VC verification session by id
   */
  public async deleteVerificationSession(tenantAgent: TenantAgent, verificationSessionId: string): Promise<void> {
    const verificationSessionRepository = tenantAgent.dependencyManager.resolve(OpenId4VcVerificationSessionRepository)
    await verificationSessionRepository.deleteById(tenantAgent.context, verificationSessionId)
  }

  private static extractAttributesFromPresentation(
    presentation: VerifiablePresentation,
  ): Record<string, unknown> | undefined {
    if (OpenId4VcVerificationSessionService.isSdJwtPresentation(presentation)) {
      const { vct, cnf, iss, iat, ...attributes } = presentation.prettyClaims
      return attributes
    } else if (OpenId4VcVerificationSessionService.isJwtVcJsonPresentation(presentation)) {
      const credentialSubject =
        presentation.presentation.verifiableCredential instanceof Array
          ? presentation.presentation.verifiableCredential?.[0].credentialSubject
          : presentation.presentation.verifiableCredential.credentialSubject
      return (credentialSubject as W3cCredentialSubject).claims
    } else if (OpenId4VcVerificationSessionService.isMdocPresentation(presentation)) {
      const firstDocClaims = Object.values(presentation.issuerClaims)[0]
      if (firstDocClaims) {
        return Object.values(firstDocClaims).reduce<Record<string, unknown>>((acc, ns) => ({ ...acc, ...ns }), {})
      }
    }
    return undefined
  }

  /** One entry per credential in the presentation; formats other than these three are left out */
  private static describePresentedCredentials(
    presentation: VerifiablePresentation,
    credentialQueryId?: string,
  ): PresentedCredentialDto[] {
    if (OpenId4VcVerificationSessionService.isSdJwtPresentation(presentation)) {
      // From the signed payload, which Credo verified the signature against, not from the disclosures
      const { iss, vct } = presentation.payload
      return [{ credentialQueryId, format: presentation.claimFormat, issuer: iss, vct }]
    } else if (OpenId4VcVerificationSessionService.isJwtVcJsonPresentation(presentation)) {
      return asArray(presentation.presentation.verifiableCredential).map((credential) => ({
        credentialQueryId,
        format: credential.claimFormat,
        issuer: credential.issuerId,
        types: credential.type,
      }))
    } else if (OpenId4VcVerificationSessionService.isMdocPresentation(presentation)) {
      // No issuer: an mdoc is signed with an X.509 certificate, which Credo checks against its trusted certificates
      return Object.keys(presentation.issuerClaims).map((docType) => ({
        credentialQueryId,
        format: presentation.claimFormat,
        docType,
      }))
    }
    return []
  }

  private static isSdJwtPresentation(presentation: VerifiablePresentation): presentation is SdJwtVc {
    return (presentation as SdJwtVc).claimFormat === ClaimFormat.SdJwtDc
  }

  private static isJwtVcJsonPresentation(
    presentation: VerifiablePresentation,
  ): presentation is W3cJwtVerifiablePresentation {
    return (presentation as W3cJwtVerifiablePresentation).claimFormat === ClaimFormat.JwtVp
  }

  private static isMdocPresentation(presentation: VerifiablePresentation): presentation is MdocDeviceResponse {
    return (presentation as MdocDeviceResponse).claimFormat === ClaimFormat.MsoMdoc
  }
}
