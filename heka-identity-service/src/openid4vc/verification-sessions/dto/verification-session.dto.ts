import type { OpenId4VcVerificationSessionRecord } from '@credo-ts/openid4vc'

import { OpenId4VcVerificationSessionState } from '@credo-ts/openid4vc'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { IsDate, IsEnum, IsNotEmpty, IsOptional, IsString } from 'class-validator'

import { OpenId4VcSiopAuthorizationResponsePayload } from './authorization-response-payload.dto'

/**
 * @example "821f9b26-ad04-4f56-89b6-e2ef9c72b36e"
 */
export type RecordId = string

export class PresentedCredentialDto {
  @ApiPropertyOptional({ description: 'The id of the DCQL credential query; absent for Presentation Exchange.' })
  @IsOptional()
  @IsString()
  public credentialQueryId?: string

  @ApiProperty({ description: 'The claim format of the credential, e.g. dc+sd-jwt, jwt_vc or mso_mdoc.' })
  @IsString()
  public format!: string

  @ApiPropertyOptional({
    description:
      'The issuer: `iss` of an SD-JWT VC, the issuer id of a W3C credential. Absent for mdoc, whose issuer is an ' +
      'X.509 certificate that is checked against the trusted certificates.',
  })
  @IsOptional()
  @IsString()
  public issuer?: string

  @ApiPropertyOptional({ description: 'The `vct` of an SD-JWT VC.' })
  @IsOptional()
  @IsString()
  public vct?: string

  @ApiPropertyOptional({ description: 'The `type` of a W3C credential.', type: [String] })
  @IsOptional()
  @IsString({ each: true })
  public types?: string[]

  @ApiPropertyOptional({ description: 'The `docType` of an mdoc.' })
  @IsOptional()
  @IsString()
  public docType?: string
}

export class OpenId4VcVerificationSessionRecordDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  public id!: RecordId

  @ApiProperty()
  @IsDate()
  public createdAt!: Date

  @ApiPropertyOptional()
  @IsOptional()
  @IsDate()
  public updatedAt?: Date

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  public type!: string

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  public publicVerifierId!: string

  /**
   * The state of the verification session.
   */
  @ApiProperty()
  @IsEnum(OpenId4VcVerificationSessionState)
  public state!: OpenId4VcVerificationSessionState

  /**
   * Optional error message of the error that occurred during the verification session. Will be set when state is {@link OpenId4VcVerificationSessionState.Error}
   */
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  public errorMessage?: string

  /**
   * The signed JWT containing the authorization request
   */
  @ApiProperty()
  @IsOptional()
  @IsString()
  public authorizationRequestJwt?: string

  /**
   * URI of the authorization request. This is the url that can be used to
   * retrieve the authorization request
   */
  @ApiProperty()
  @IsOptional()
  @IsString()
  public authorizationRequestUri?: string

  /**
   * The payload of the received authorization response
   */
  @ApiPropertyOptional()
  @IsOptional()
  public authorizationResponsePayload?: OpenId4VcSiopAuthorizationResponsePayload

  @ApiPropertyOptional()
  @IsOptional()
  public sharedAttributes?: Record<string, unknown>

  @ApiPropertyOptional({
    description:
      'The presented SD-JWT VC, W3C JWT (VC Data Model 1.1) and mdoc credentials, in the order of the response; ' +
      'other formats are left out. Check their issuer and type before trusting ' +
      '`sharedAttributes`: the service verifies the presentation, not whether its issuer is trusted.',
    type: [PresentedCredentialDto],
  })
  @IsOptional()
  public presentedCredentials?: PresentedCredentialDto[]

  public constructor(params: OpenId4VcVerificationSessionRecordDto) {
    this.id = params.id
    this.createdAt = params.createdAt
    this.updatedAt = params.updatedAt
    this.type = params.type
    this.publicVerifierId = params.publicVerifierId
    this.state = params.state
    this.errorMessage = params.errorMessage
    this.authorizationRequestJwt = params.authorizationRequestJwt
    this.authorizationRequestUri = params.authorizationRequestUri
    this.authorizationResponsePayload = params.authorizationResponsePayload
    this.sharedAttributes = params.sharedAttributes
    this.presentedCredentials = params.presentedCredentials
  }

  public static fromOpenId4VcVerificationSessionRecord(
    record: OpenId4VcVerificationSessionRecord,
    presentation?: Pick<OpenId4VcVerificationSessionRecordDto, 'sharedAttributes' | 'presentedCredentials'>,
  ): OpenId4VcVerificationSessionRecordDto {
    return new OpenId4VcVerificationSessionRecordDto({
      ...record,
      publicVerifierId: record.verifierId,
      authorizationResponsePayload: record.authorizationResponsePayload,
      sharedAttributes: presentation?.sharedAttributes,
      presentedCredentials: presentation?.presentedCredentials,
    })
  }
}
