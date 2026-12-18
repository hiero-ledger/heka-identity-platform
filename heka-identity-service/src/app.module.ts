import { join, resolve } from 'path'

import { Module } from '@nestjs/common'
import { ConditionalModule } from '@nestjs/config'
import { EventEmitterModule } from '@nestjs/event-emitter'
import { ServeStaticModule } from '@nestjs/serve-static'

import { CredentialV2Module } from 'credential-v2'
import { DemoModule } from 'demo'
import { MdocIssuerCaModule } from 'mdoc-issuer-ca'
import { OpenId4VcIssuanceSessionModule } from 'openid4vc/issuance-sessions'
import { OpenId4VcIssuerModule } from 'openid4vc/issuer/issuer.module'
import { OpenId4VcStarterModule } from 'openid4vc/starter'
import { OpenId4VcVerifierModule } from 'openid4vc/verifier/verifier.module'
import { PrepareWalletModule } from 'prepare-wallet'
import { SdJwtVcIssuerModule } from 'sdjwt-vc-issuer'
import { VerificationTemplateModule } from 'verification-template/verification-template.module'
import { X509SigningModule } from 'x509-signing'
import { X509TrustModule } from 'x509-trust'

import { LoggerModule } from './common/logger'
import { OCAModule } from './common/oca/oca.module'
import { fileStorageConfigDefaults } from './config/file-storage'
import { isContributorVerificationEnabled } from './config/github'
import { ConnectionModule } from './connection'
import { ContributorCredentialModule } from './contributor-credential'
import { ContributorOnboardingModule } from './contributor-onboarding'
import { CoreModule } from './core'
import { CredentialModule } from './credential'
import { CredentialDefinitionModule } from './credential-definition'
import { DidModule } from './did'
import { GpgChallengeModule } from './gpg-challenge/gpg-challenge.module'
import { HealthModule } from './health'
import { IssuanceTemplateModule } from './issuance-template'
import { OpenId4VcVerificationSessionModule } from './openid4vc/verification-sessions'
import { ProofModule } from './proof'
import { RevocationModule } from './revocation'
import { SchemaModule } from './schema'
import { SchemaV2Module } from './schema-v2'
import { UserModule } from './user'

const _appRoot = typeof __dirname !== 'undefined' ? resolve(__dirname, '..') : process.cwd()

@Module({
  imports: [
    ServeStaticModule.forRoot({
      rootPath: join(_appRoot, fileStorageConfigDefaults.fileSystem.path),
    }),
    CoreModule,
    UserModule,
    DidModule,
    SchemaModule,
    SchemaV2Module,
    IssuanceTemplateModule,
    VerificationTemplateModule,
    CredentialDefinitionModule,
    ConnectionModule,
    CredentialModule,
    ProofModule,
    OpenId4VcStarterModule,
    OpenId4VcIssuerModule,
    OpenId4VcIssuanceSessionModule,
    OpenId4VcVerifierModule,
    OpenId4VcVerificationSessionModule,
    HealthModule,
    RevocationModule,
    PrepareWalletModule,
    CredentialV2Module,
    // Optional contributor verification (CONTRIBUTOR_VERIFICATION_ENABLED): without it, these routes don't exist
    ConditionalModule.registerWhen(ContributorOnboardingModule, isContributorVerificationEnabled),
    ConditionalModule.registerWhen(GpgChallengeModule, isContributorVerificationEnabled),
    ConditionalModule.registerWhen(ContributorCredentialModule, isContributorVerificationEnabled),
    OCAModule,
    DemoModule,
    X509SigningModule,
    MdocIssuerCaModule,
    X509TrustModule,
    SdJwtVcIssuerModule,
    EventEmitterModule.forRoot(),
    LoggerModule.forRoot(), // must be dynamic and the last initialized module in the app except for AppModule itself
  ],
})
export class AppModule {}
