import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { Type } from 'class-transformer'
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  registerDecorator,
  ValidateIf,
  ValidateNested,
  ValidationArguments,
} from 'class-validator'

import { X509_CLIENT_ID_PREFIXES, X509ClientIdPrefix } from 'x509-signing/x509-signer.types'

import { DcqlQueryDto } from './dcql-query.dto'
import { DifPresentationExchangeDefinitionV2 } from './presentation-exchange-definition.dto'
import { OpenId4VcVerificationSessionRecordDto } from './verification-session.dto'

export enum VerificationSessionVersion {
  V1 = 'v1',
  V1Draft21 = 'v1.draft21',
  V1Draft24 = 'v1.draft24',
}

/** `none` asks for an unsigned request, so a signing `did` beside it is a contradiction, not a fallback. */
function IsNotNoneWithDid() {
  return (object: object, propertyName: string) =>
    registerDecorator({
      name: 'isNotNoneWithDid',
      target: object.constructor,
      propertyName,
      options: { message: 'method "none" asks for an unsigned request and cannot be combined with a did' },
      validator: {
        validate: (method: unknown, { object: signer }: ValidationArguments) =>
          method !== 'none' || (signer as RequestSignerDto).did == null,
      },
    })
}

/**
 * How the OpenID4VP authorization request is signed.
 * - `did`  — sign with `did` (the default).
 * - `x5c`  — sign with the tenant's X.509 signer (`clientIdPrefix` / `certificateId`).
 * - `none` — unsigned: only with the DC API response modes, and without a `did`.
 */
export class RequestSignerDto {
  @ApiProperty({ enum: ['did', 'x5c', 'none'] })
  @IsIn(['did', 'x5c', 'none'])
  @IsNotNoneWithDid()
  public method!: 'did' | 'x5c' | 'none'

  @ApiPropertyOptional({ description: 'Signing DID. Required when method is "did"; not allowed with "none".' })
  @ValidateIf((o: RequestSignerDto) => o.method === 'did')
  @IsString()
  @IsNotEmpty()
  public did?: string

  /**
   * Relative id of the DID's verification method to sign the request with (method "did").
   * Defaults to the first one referenced from `authentication`.
   * @example #key-1
   */
  @ApiPropertyOptional({ example: '#key-1' })
  @IsOptional()
  @Matches(/^#.+/, { message: 'keyId must be a relative DID URL, e.g. #key-1' })
  public keyId?: string

  @ApiPropertyOptional({
    enum: [...X509_CLIENT_ID_PREFIXES],
    description: 'X.509 client_id prefix (method "x5c"). Defaults to x509_hash.',
  })
  @ValidateIf((o: RequestSignerDto) => o.method === 'x5c')
  @IsOptional()
  @IsIn(X509_CLIENT_ID_PREFIXES)
  public clientIdPrefix?: X509ClientIdPrefix

  @ApiPropertyOptional({
    description: 'Specific X.509 signer id (method "x5c"). Defaults to the tenant default for the prefix.',
  })
  @ValidateIf((o: RequestSignerDto) => o.method === 'x5c')
  @IsOptional()
  @IsString()
  public certificateId?: string
}

/**
 * @example
 * {
 *   "publicVerifierId": "1ab30c0e-1adb-4f01-90e8-cfd425c0a311",
 *   "requestSigner": {
 *     "method": "did",
 *     "did": "did:key:z6MkgViwfstCL1L9i8tgsdAYEu5A62W5mA9DcmSygVVVLFuU"
 *   },
 *   "presentationExchange": {
 *     "definition": {
 *       "id": "73797b0c-dae6-46a7-9700-7850855fee22",
 *       "name": "Example Presentation Definition",
 *       "input_descriptors": [
 *         {
 *           "id": "64125742-8b6c-422e-82cd-1beb5123ee8f",
 *           "constraints": {
 *             "limit_disclosure": "required",
 *             "fields": [
 *               {
 *                 "path": [
 *                   "$.age.over_18"
 *                 ],
 *                 "filter": {
 *                   "type": "boolean"
 *                 }
 *               }
 *             ]
 *           },
 *           "name": "Requested Sd Jwt Example Credential",
 *           "purpose": "To provide an example of requesting a credential"
 *         }
 *       ]
 *     }
 *   }
 * }
 */
export class OpenId4VcVerificationSessionCreateRequestDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  public publicVerifierId!: string

  @ApiPropertyOptional({
    type: RequestSignerDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => RequestSignerDto)
  public requestSigner?: RequestSignerDto

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  public idToken?: boolean

  @ApiPropertyOptional()
  @IsOptional()
  public presentationExchange?: {
    definition: DifPresentationExchangeDefinitionV2
  }

  @ApiPropertyOptional()
  @IsOptional()
  public dcql?: {
    query: DcqlQueryDto
  }

  @ApiPropertyOptional({ enum: ['v1', 'v1.draft21', 'v1.draft24'], default: 'v1.draft21' })
  @IsOptional()
  @IsEnum(VerificationSessionVersion)
  public version?: VerificationSessionVersion

  @ApiPropertyOptional({
    enum: ['direct_post', 'direct_post.jwt', 'dc_api', 'dc_api.jwt'],
  })
  @IsOptional()
  @IsString()
  public responseMode?: 'direct_post' | 'direct_post.jwt' | 'dc_api' | 'dc_api.jwt'

  @ApiPropertyOptional({
    type: [String],
  })
  @IsOptional()
  public expectedOrigins?: string[]
}

export class OpenId4VcVerifyDcApiRequestDto {
  @ApiProperty()
  @IsObject()
  public authorizationResponse!: Record<string, unknown>

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  public origin!: string
}

export class OpenId4VcVerificationSessionCreateRequestResponse {
  @ApiProperty({ type: OpenId4VcVerificationSessionRecordDto })
  public verificationSession!: OpenId4VcVerificationSessionRecordDto

  /**
   * @example openid://?request_uri=https%3A%2F%2Fexample.com%2Fsiop%2F6b293c23-d55a-4c6a-8c6a-877d69a70b4d%2Fauthorization-requests%2F6e7dce29-9d6a-4a13-a820-6a19b2ea9945
   */
  @ApiProperty()
  public authorizationRequest!: string

  /**
   * The authorization request object to pass to the Digital Credentials API (navigator.credentials.get).
   * Only present when responseMode is dc_api or dc_api.jwt.
   */
  @ApiPropertyOptional()
  public authorizationRequestObject?: Record<string, unknown>
}
