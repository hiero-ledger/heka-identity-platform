import { Module } from '@nestjs/common'

import { AgentModule } from 'common/agent'
import { X509SigningModule } from 'x509-signing'

import { EuTrustAnchorIngestionService } from './eu-trust-anchor-ingestion.service'
import { IacaCertificatePublicController } from './iaca-certificate.public.controller'
import { MdocIssuerCaController } from './mdoc-issuer-ca.controller'
import { MdocIssuerCaService } from './mdoc-issuer-ca.service'
import { MDOC_ISSUER_CA_SERVICE, VERIFIER_TRUST_ANCHOR_SERVICE } from './mdoc-issuer-ca.tokens'
import { SchemeTrustListController } from './scheme-trust-list.controller'
import { SchemeTrustListService } from './scheme-trust-list.service'
import { VerifierTrustAnchorService } from './verifier-trust-anchor.service'

@Module({
  imports: [AgentModule, X509SigningModule],
  controllers: [MdocIssuerCaController, IacaCertificatePublicController, SchemeTrustListController],
  providers: [
    MdocIssuerCaService,
    EuTrustAnchorIngestionService,
    SchemeTrustListService,
    VerifierTrustAnchorService,
    { provide: MDOC_ISSUER_CA_SERVICE, useExisting: MdocIssuerCaService },
    { provide: VERIFIER_TRUST_ANCHOR_SERVICE, useExisting: VerifierTrustAnchorService },
  ],
  exports: [
    MdocIssuerCaService,
    MDOC_ISSUER_CA_SERVICE,
    EuTrustAnchorIngestionService,
    SchemeTrustListService,
    VerifierTrustAnchorService,
    VERIFIER_TRUST_ANCHOR_SERVICE,
  ],
})
export class MdocIssuerCaModule {}
