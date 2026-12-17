import { AgentContext, injectable, isDid, Kms } from '@credo-ts/core'
import {
  OpenId4VciCredentialConfigurationsSupportedWithFormats,
  OpenId4VciCredentialIssuerMetadataDisplay,
} from '@credo-ts/openid4vc'
import { BadRequestException, ConflictException } from '@nestjs/common'

import { TenantAgent } from 'common/agent'
import { DidService } from 'did/did.service'

import { toRecord } from '../../utils/array'

import { AccessCertificateService } from './access-certificate.service'
import {
  FindSupportedCredentialsDto,
  OpenId4VcIssuerRecordDto,
  OpenId4VcIssuersCreateDto,
  OpenId4VcIssuersUpdateMetadataDto,
} from './dto'
import {
  CredoCredentialConfigurationSupportedWithId,
  DisplayMetadata,
  OpenId4VciCredentialConfigurationSupportedWithId,
} from './dto/common/credential'
import { UpdateIssuerSupportedCredentialsAction } from './dto/update-issuer.dto'

@injectable()
export class OpenId4VcIssuerService {
  public constructor(
    private readonly didService: DidService,
    private readonly accessCertificateService: AccessCertificateService,
  ) {}

  public async createIssuer(
    tenantAgent: TenantAgent,
    options: OpenId4VcIssuersCreateDto,
  ): Promise<OpenId4VcIssuerRecordDto> {
    // Credo routes the public OID4VCI endpoints of an issuer id to the first tenant whose issuer or verifier has that
    // id, so only the wallet that holds a DID may use it
    if (isDid(options.publicIssuerId)) {
      await this.didService.assertOwnActiveDid(tenantAgent, options.publicIssuerId)
    }

    const allIssuers = await tenantAgent.openid4vc.issuer.getAllIssuers()
    const existingIssuers = allIssuers.filter((i) => i.issuerId === options.publicIssuerId)
    if (existingIssuers.length) {
      throw new ConflictException(`Issuer with DID ${options.publicIssuerId} has been already created`)
    }

    // When enabled, sign the issuer metadata (a signed_metadata JWT carrying the access cert's
    // x5c chain) so the wallet can authenticate the issuer at issuance. `undefined` when disabled → the
    // served metadata is byte-identical to today. Credo mints/stores/re-signs the JWT and serves it at
    // .well-known/openid-credential-issuer under `Accept: application/jwt`.
    const accessCertificateChain = await this.accessCertificateService.loadAccessCertificateChain(tenantAgent.context)

    const issuer = await tenantAgent.openid4vc.issuer.createIssuer({
      issuerId: options.publicIssuerId,
      credentialConfigurationsSupported: this.parseCredentialsSupported(tenantAgent, options.credentialsSupported),
      display: options.display,
      ...(accessCertificateChain ? { metadataSigner: { method: 'x5c' as const, x5c: accessCertificateChain } } : {}),
    })
    return OpenId4VcIssuerRecordDto.fromOpenIdVcIssuerRecord(issuer)
  }

  public async find(tenantAgent: TenantAgent, publicIssuerId: string): Promise<OpenId4VcIssuerRecordDto[]> {
    const allIssuers = await tenantAgent.openid4vc.issuer.getAllIssuers()
    const issuers = allIssuers.filter((i) => i.issuerId === publicIssuerId)
    return issuers.map((issuer) => OpenId4VcIssuerRecordDto.fromOpenIdVcIssuerRecord(issuer))
  }

  public async updateIssuerMetadata(
    tenantAgent: TenantAgent,
    issuerId: string,
    req: OpenId4VcIssuersUpdateMetadataDto,
  ): Promise<OpenId4VcIssuerRecordDto> {
    const issuer = await tenantAgent.openid4vc.issuer.getIssuerByIssuerId(issuerId)

    let credentialConfigurationsSupported = {}
    let display: OpenId4VciCredentialIssuerMetadataDisplay[] = []

    const credentialsSupportedRecord: OpenId4VciCredentialConfigurationsSupportedWithFormats | undefined =
      req.credentialsSupported ? this.parseCredentialsSupported(tenantAgent, req.credentialsSupported) : undefined
    switch (req.action) {
      case UpdateIssuerSupportedCredentialsAction.Replace: {
        credentialConfigurationsSupported = credentialsSupportedRecord ?? issuer.credentialConfigurationsSupported
        display = req.display ?? []
        break
      }
      case UpdateIssuerSupportedCredentialsAction.Add: {
        const credentialsSupportedIds = Object.keys(issuer.credentialConfigurationsSupported)
        const duplicate = (
          req.credentialsSupported as {
            id: string
          }[]
        ).find((credential) => credentialsSupportedIds.includes(credential.id))
        if (duplicate) {
          throw new BadRequestException(`Credential with id ${duplicate.id} already exists.`)
        }

        credentialConfigurationsSupported = credentialsSupportedRecord
          ? { ...issuer.credentialConfigurationsSupported, ...credentialsSupportedRecord }
          : issuer.credentialConfigurationsSupported
        display = issuer.display ? issuer.display.concat(req.display ?? []) : []
        break
      }
      default: {
        credentialConfigurationsSupported = credentialsSupportedRecord ?? issuer.credentialConfigurationsSupported
      }
    }

    // FIXME: should return the updated record, now we fetch (AGAIN!!)
    await tenantAgent.openid4vc.issuer.updateIssuerMetadata({
      issuerId,
      credentialConfigurationsSupported,
      display,
    })

    const updatedIssuer = await tenantAgent.openid4vc.issuer.getIssuerByIssuerId(issuerId)
    return OpenId4VcIssuerRecordDto.fromOpenIdVcIssuerRecord(updatedIssuer)
  }

  public async supportedCredentials(
    tenantAgent: TenantAgent,
    query: FindSupportedCredentialsDto,
  ): Promise<OpenId4VciCredentialConfigurationSupportedWithId[]> {
    const issuer = await tenantAgent.openid4vc.issuer.getIssuerByIssuerId(query.publicIssuerId)

    return Object.entries(issuer.credentialConfigurationsSupported)
      .reduce<CredoCredentialConfigurationSupportedWithId[]>(
        (supportedConfigurations, [configurationId, credentialConfiguration]) => {
          if (query.credentialType && credentialConfiguration.format === query.credentialType) {
            supportedConfigurations.push({ id: configurationId, ...credentialConfiguration })
          }
          return supportedConfigurations
        },
        [],
      )
      .map((credential) =>
        OpenId4VciCredentialConfigurationSupportedWithId.fromOpenIdVcCredentialSupportedWithId(credential),
      )
  }

  public async applyUserDisplay(tenantAgent: TenantAgent, display: DisplayMetadata): Promise<void> {
    const dids = await tenantAgent.dids.getCreatedDids()
    for (const did of dids) {
      const issuerRecords = await this.find(tenantAgent, did.did)
      for (const issuer of issuerRecords) {
        await this.updateIssuerMetadata(tenantAgent, issuer.publicIssuerId, {
          action: UpdateIssuerSupportedCredentialsAction.Replace,
          display: [display],
        })
      }
    }
  }

  private parseCredentialsSupported(
    tenantAgent: TenantAgent,
    credentialsSupported: OpenId4VciCredentialConfigurationSupportedWithId[],
  ): OpenId4VciCredentialConfigurationsSupportedWithFormats {
    let credentialConfigurationsSupported = credentialsSupported

    // Add default proof_types_supported property, if needed
    if (credentialsSupported.some((configuration) => !configuration.proof_types_supported)) {
      const supportedSignatureAlgorithms = this.getSupportedJwaSignatureAlgorithms(tenantAgent.context)
      credentialConfigurationsSupported = credentialConfigurationsSupported.map((configuration) => {
        if (!configuration.proof_types_supported) {
          configuration.proof_types_supported = {
            jwt: { proof_signing_alg_values_supported: supportedSignatureAlgorithms },
          }
        }
        return configuration
      })
    }

    return toRecord(credentialConfigurationsSupported, 'id') as OpenId4VciCredentialConfigurationsSupportedWithFormats
  }

  private getSupportedJwaSignatureAlgorithms(agentContext: AgentContext) {
    const kms = agentContext.resolve(Kms.KeyManagementApi)
    return Object.values(Kms.KnownJwaSignatureAlgorithms).filter(
      (algorithm) =>
        kms.supportedBackendsForOperation({
          operation: 'sign',
          algorithm,
        }).length > 0,
    )
  }
}
