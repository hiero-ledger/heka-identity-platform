import { Module } from '@nestjs/common'

import { AgentModule } from 'common/agent'
import { X509SigningModule } from 'x509-signing'

import { EuTrustAnchorIngestionService } from './eu-trust-anchor-ingestion.service'
import { SchemeTrustListController } from './scheme-trust-list.controller'
import { SchemeTrustListService } from './scheme-trust-list.service'
import { VerifierTrustAnchorService } from './verifier-trust-anchor.service'
import { VERIFIER_TRUST_ANCHOR_SERVICE } from './x509-trust.tokens'

/**
 * Trust for every X.509-signed credential: Heka's own trust lists, the verifier's trust hook and its sources, and the
 * ingestion of the EU lists.
 */
@Module({
  imports: [AgentModule, X509SigningModule],
  controllers: [SchemeTrustListController],
  providers: [
    EuTrustAnchorIngestionService,
    SchemeTrustListService,
    VerifierTrustAnchorService,
    { provide: VERIFIER_TRUST_ANCHOR_SERVICE, useExisting: VerifierTrustAnchorService },
  ],
  exports: [
    EuTrustAnchorIngestionService,
    SchemeTrustListService,
    VerifierTrustAnchorService,
    VERIFIER_TRUST_ANCHOR_SERVICE,
  ],
})
export class X509TrustModule {}
