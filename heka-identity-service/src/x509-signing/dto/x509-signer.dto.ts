import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { IsBoolean, IsIn, IsInt, IsOptional, Max, Min } from 'class-validator'

import {
  X509_CLIENT_ID_PREFIXES,
  X509_SIGNER_MAX_VALIDITY_DAYS,
  X509ClientIdPrefix,
  X509Signer,
} from '../x509-signer.types'

export class ProvisionX509SignerDto {
  @ApiPropertyOptional({
    enum: [...X509_CLIENT_ID_PREFIXES],
    default: 'x509_hash',
    description: 'For x509_san_dns the certificate carries the public host of the service as its SAN dNSName.',
  })
  @IsOptional()
  @IsIn(X509_CLIENT_ID_PREFIXES)
  public clientIdPrefix?: X509ClientIdPrefix

  @ApiPropertyOptional({
    description:
      'Mark as the default for its clientIdPrefix. Unset, the signer becomes the default only when its clientIdPrefix has none.',
  })
  @IsOptional()
  @IsBoolean()
  public makeDefault?: boolean

  @ApiPropertyOptional({
    default: 365,
    minimum: 1,
    maximum: X509_SIGNER_MAX_VALIDITY_DAYS,
    description: 'Certificate validity in whole days. The certificate must also expire before the service root CA.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(X509_SIGNER_MAX_VALIDITY_DAYS)
  public validityDays?: number
}

export class X509SignerDto {
  @ApiProperty()
  public id!: string

  @ApiProperty({ enum: [...X509_CLIENT_ID_PREFIXES] })
  public clientIdPrefix!: X509ClientIdPrefix

  @ApiProperty({ description: 'Hex SHA-256 thumbprint of the leaf certificate.' })
  public fingerprint!: string

  @ApiProperty({ description: 'Base64 DER certificate — register this in the wallet request-signer trust set.' })
  public certificateBase64!: string

  @ApiProperty()
  public isDefault!: boolean

  @ApiProperty()
  public createdAt!: string

  @ApiProperty()
  public notAfter!: string

  @ApiProperty({ description: 'Whole days until the certificate expires (negative once expired).' })
  public expiresInDays!: number

  @ApiProperty({ description: 'True once the certificate is past its notAfter — rotate to restore signing.' })
  public expired!: boolean

  // The KMS keyId is intentionally NOT exposed — it is an internal Askar handle.
  public static fromSigner(identity: X509Signer): X509SignerDto {
    const dto = new X509SignerDto()
    dto.id = identity.id
    dto.clientIdPrefix = identity.clientIdPrefix
    dto.fingerprint = identity.fingerprint
    dto.certificateBase64 = identity.certificateBase64
    dto.isDefault = identity.isDefault
    dto.createdAt = identity.createdAt
    dto.notAfter = identity.notAfter

    const msUntilExpiry = new Date(identity.notAfter).getTime() - Date.now()
    dto.expiresInDays = Math.floor(msUntilExpiry / (24 * 60 * 60 * 1000))
    dto.expired = msUntilExpiry <= 0
    return dto
  }
}

export class X509RootCertificateDto {
  @ApiProperty({
    description: 'Base64 DER root CA certificate — the wallet trust anchor for every X.509 signer of the service.',
  })
  public certificateBase64!: string

  @ApiProperty({ description: 'Hex SHA-256 thumbprint of the root CA certificate.' })
  public fingerprint!: string
}

export class RotateX509SignerDto {
  @ApiPropertyOptional({
    default: 365,
    minimum: 1,
    maximum: X509_SIGNER_MAX_VALIDITY_DAYS,
    description: 'Validity in whole days for the reissued certificate (same bounds as provisioning).',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(X509_SIGNER_MAX_VALIDITY_DAYS)
  public validityDays?: number
}
