import { OpenId4VciCredentialFormatProfile } from '@credo-ts/openid4vc'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { Type } from 'class-transformer'
import {
  IsArray,
  IsDefined,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator'

import { ISSUER_MODES, IssuerMode } from '../../../utils/oid4vc'
import { IsValidDynamicObject } from '../../../utils/validation'

import { OpenId4VcIssuanceSessionRecordDto } from './issuance-session.dto'

export enum CredentialVersion {
  V1Draft11_15 = 'v1.draft11-15',
  V1Draft15 = 'v1.draft15',
}

export class DisclosureFrame {
  /**
   * Claims to make selectively disclosable. `status` is not allowed: the issuer sets it, always disclosed.
   */
  @ApiProperty()
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  public _sd?: string[]
}

export class CredentialIssuer {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  public method!: 'did'

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  public did!: string

  /**
   * Relative id of the DID's verification method to sign the credential (or the OpenID4VP request) with.
   * Defaults to the first one with the purposes signing needs.
   * @example #key-1
   */
  @ApiPropertyOptional({ example: '#key-1' })
  @IsOptional()
  @Matches(/^#.+/, { message: 'keyId must be a relative DID URL, e.g. #key-1' })
  public keyId?: string

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  public name?: string

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  public url?: string

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  public image?: string
}

export class CredentialPayload {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  public vct?: string;

  [key: string]: unknown
}

export class OpenId4VcIssuanceSessionCreateOfferCredentialOptions {
  /**
   * The id of the `credential_supported` entry that is present in the issuer
   * metadata. This id is used to identify the credential that is being offered.
   *
   * @example "ExampleCredentialSdJwtVc"
   */
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  public credentialSupportedId!: string

  /**
   * The format of the credential that is being offered.
   * MUST match the format of the `credential_supported` entry.
   *
   * @example {@link OpenId4VciCredentialFormatProfile.SdJwtVc}
   */
  @ApiProperty()
  @IsEnum(OpenId4VciCredentialFormatProfile)
  public format!: OpenId4VciCredentialFormatProfile

  /**
   * The DID issuer of the credential. Required for every DID-signed credential; not applicable — and
   * therefore optional — for an SD-JWT VC offered with `issuerMode: 'x5c'`, which is signed with the
   * tenant's X.509 issuer certificate instead.
   */
  @ApiProperty({
    type: CredentialIssuer,
    required: false,
    description: 'The DID issuer. Required unless the credential is an SD-JWT VC with `issuerMode: "x5c"`.',
  })
  @ValidateIf((options: { issuerMode?: IssuerMode }) => options.issuerMode !== 'x5c')
  @IsDefined()
  @ValidateNested()
  @Type(() => CredentialIssuer)
  public issuer?: CredentialIssuer
}

export class OpenId4VcIssuanceSessionCreateOfferSdJwtCredentialOptions extends OpenId4VcIssuanceSessionCreateOfferCredentialOptions {
  @ApiProperty()
  @IsEnum(OpenId4VciCredentialFormatProfile)
  public format!: OpenId4VciCredentialFormatProfile.SdJwtVc

  /**
   * Issuer mode for this SD-JWT VC: `did` (default) signs with the issuer DID; `x5c` signs with the
   * X.509 certificate of the OpenID4VCI issuer (HAIP) and sets `iss` to its credential issuer identifier.
   * When `x5c`, the `issuer.did` is ignored.
   */
  @ApiPropertyOptional({ enum: [...ISSUER_MODES], default: 'did' })
  @IsOptional()
  @IsIn(ISSUER_MODES)
  public issuerMode?: IssuerMode

  /**
   * The payload of the credential that will be issued.
   *
   * If `vct` claim is included, it MUST match the `vct` claim from the issuer metadata.
   * If `vct` claim is not included, it will be added automatically.
   * The `status` claim is set by the issuer (IETF Token Status List) and must not be included.
   *
   * @example
   * {
   *   "first_name": "John",
   *   "last_name": "Doe",
   *   "age": {
   *      "over_18": true,
   *      "over_21": true,
   *      "over_65": false
   *   }
   * }
   */
  @ApiProperty()
  @IsValidDynamicObject()
  public payload!: CredentialPayload

  /**
   * A disclosure frame object containing selective disclosure flags.
   *
   * @example
   * {
   *   _sd: ["age.over_21", "age.over_18", "age.over_65"]
   * }
   */
  @ApiProperty({ type: DisclosureFrame })
  @ValidateNested()
  @Type(() => DisclosureFrame)
  public disclosureFrame!: DisclosureFrame
}

export class OpenId4VcIssuanceSessionCreateOfferJwtVcJsonCredentialOptions extends OpenId4VcIssuanceSessionCreateOfferCredentialOptions {
  @ApiProperty()
  @IsEnum(OpenId4VciCredentialFormatProfile)
  public format!: OpenId4VciCredentialFormatProfile.JwtVcJson

  /**
   * The payload of the credential that will be issued.
   *
   * If `vct` claim is included, it MUST match the `vct` claim from the issuer metadata.
   * If `vct` claim is not included, it will be added automatically.
   *
   * @example
   * {
   *   "first_name": "John",
   *   "last_name": "Doe"
   * }
   */
  @ApiPropertyOptional()
  @IsOptional()
  public credentialSubject?: {
    [key: string]: unknown
  }
}

export class OpenId4VcIssuanceSessionCreateOfferJwtVcJsonLdCredentialOptions extends OpenId4VcIssuanceSessionCreateOfferCredentialOptions {
  @ApiProperty()
  @IsEnum(OpenId4VciCredentialFormatProfile)
  public format!: OpenId4VciCredentialFormatProfile.JwtVcJsonLd

  @ApiProperty()
  @IsArray()
  public '@context'!: Array<string>

  @ApiPropertyOptional()
  @IsOptional()
  public credentialSubject?: {
    [key: string]: unknown
  }
}

export class OpenId4VcIssuanceSessionCreateOfferLdpVcCredentialOptions extends OpenId4VcIssuanceSessionCreateOfferCredentialOptions {
  @ApiProperty()
  @IsEnum(OpenId4VciCredentialFormatProfile)
  public format!: OpenId4VciCredentialFormatProfile.LdpVc

  @ApiProperty()
  @IsArray()
  public '@context'!: Array<string>

  @ApiPropertyOptional()
  @IsOptional()
  public credentialSubject?: {
    [key: string]: unknown
  }

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  public issuanceDate?: string

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  public expirationDate?: string
}

export class OpenId4VcIssuanceSessionCreateOfferMsoMdocCredentialOptions {
  @ApiProperty()
  @IsEnum(OpenId4VciCredentialFormatProfile)
  public format!: OpenId4VciCredentialFormatProfile.MsoMdoc

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  public credentialSupportedId!: string

  /**
   * The namespace-keyed claims for the mDL credential.
   *
   * @example
   * {
   *   "org.iso.18013.5.1": {
   *     "family_name": "Doe",
   *     "given_name": "John",
   *     "birth_date": "1990-01-01"
   *   }
   * }
   */
  @ApiProperty()
  @IsValidDynamicObject()
  public namespaces!: Record<string, Record<string, unknown>>
}

export class OpenId4VciTxCode {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  public input_mode?: 'text' | 'numeric'

  @ApiProperty()
  @IsNumber()
  public length?: number

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, 300)
  public description?: string;

  [key: string]: unknown
}

export class OpenId4VciPreAuthorizedCodeFlowConfig {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  public preAuthorizedCode?: string

  @ApiPropertyOptional({ type: OpenId4VciTxCode })
  @IsOptional()
  @ValidateNested()
  @Type(() => OpenId4VciTxCode)
  public txCode?: OpenId4VciTxCode

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  public authorizationServerUrl?: string
}

export class OpenId4VcIssuanceSessionsCreateOfferDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  public publicIssuerId!: string

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  public baseUri?: string

  @ApiPropertyOptional({ type: OpenId4VciPreAuthorizedCodeFlowConfig })
  @IsOptional()
  @ValidateNested()
  @Type(() => OpenId4VciPreAuthorizedCodeFlowConfig)
  public preAuthorizedCodeFlowConfig?: OpenId4VciPreAuthorizedCodeFlowConfig

  @ApiPropertyOptional()
  @IsOptional()
  public issuanceMetadata?: Record<string, unknown>

  @ApiPropertyOptional({ enum: CredentialVersion })
  @IsOptional()
  @IsEnum(CredentialVersion)
  public version?: CredentialVersion

  @ApiPropertyOptional({
    type: 'integer',
    description: 'How long the offer can be redeemed, in seconds. Default: 180.',
    minimum: 30,
    maximum: 86400,
    example: 600,
  })
  @IsOptional()
  @IsInt()
  @Min(30)
  @Max(86400)
  public offerExpiresInSeconds?: number

  @ApiPropertyOptional({ type: [OpenId4VcIssuanceSessionCreateOfferCredentialOptions] })
  @ValidateNested({ each: true })
  @IsArray()
  @Type(() => OpenId4VcIssuanceSessionCreateOfferCredentialOptions, {
    keepDiscriminatorProperty: true,
    discriminator: {
      property: 'format',
      subTypes: [
        {
          value: OpenId4VcIssuanceSessionCreateOfferSdJwtCredentialOptions,
          name: OpenId4VciCredentialFormatProfile.SdJwtVc,
        },
        {
          value: OpenId4VcIssuanceSessionCreateOfferJwtVcJsonCredentialOptions,
          name: OpenId4VciCredentialFormatProfile.JwtVcJson,
        },
        {
          value: OpenId4VcIssuanceSessionCreateOfferJwtVcJsonLdCredentialOptions,
          name: OpenId4VciCredentialFormatProfile.JwtVcJsonLd,
        },
        {
          value: OpenId4VcIssuanceSessionCreateOfferLdpVcCredentialOptions,
          name: OpenId4VciCredentialFormatProfile.LdpVc,
        },
        {
          value: OpenId4VcIssuanceSessionCreateOfferMsoMdocCredentialOptions,
          name: OpenId4VciCredentialFormatProfile.MsoMdoc,
        },
      ],
    },
  })
  public credentials!: Array<
    | OpenId4VcIssuanceSessionCreateOfferSdJwtCredentialOptions
    | OpenId4VcIssuanceSessionCreateOfferJwtVcJsonCredentialOptions
    | OpenId4VcIssuanceSessionCreateOfferJwtVcJsonLdCredentialOptions
    | OpenId4VcIssuanceSessionCreateOfferLdpVcCredentialOptions
    | OpenId4VcIssuanceSessionCreateOfferMsoMdocCredentialOptions
  >
}

export class OpenId4VcIssuanceSessionsCreateOfferResponse {
  @ApiProperty({ type: OpenId4VcIssuanceSessionRecordDto })
  public issuanceSession!: OpenId4VcIssuanceSessionRecordDto

  /**
   * @example openid-credential-offer://?credential_offer_uri=https%3A%2F%2Fexample.com%2Foid4vci%2F6b293c23-d55a-4c6a-8c6a-877d69a70b4d%2Foffers%2F6e7dce29-9d6a-4a13-a820-6a19b2ea9945
   */
  @ApiProperty()
  public credentialOffer!: string
}
