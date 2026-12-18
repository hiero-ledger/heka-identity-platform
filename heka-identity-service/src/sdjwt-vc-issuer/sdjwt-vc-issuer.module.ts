import { Module } from '@nestjs/common'

import { AgentModule } from 'common/agent'
import { X509SigningModule } from 'x509-signing'

import { SdJwtVcIssuerService } from './sdjwt-vc-issuer.service'
import { SDJWT_VC_ISSUER_SERVICE } from './sdjwt-vc-issuer.tokens'

@Module({
  imports: [AgentModule, X509SigningModule],
  providers: [SdJwtVcIssuerService, { provide: SDJWT_VC_ISSUER_SERVICE, useExisting: SdJwtVcIssuerService }],
  exports: [SdJwtVcIssuerService, SDJWT_VC_ISSUER_SERVICE],
})
export class SdJwtVcIssuerModule {}
