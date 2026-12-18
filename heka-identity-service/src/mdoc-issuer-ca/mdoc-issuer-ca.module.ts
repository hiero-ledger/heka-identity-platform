import { Module } from '@nestjs/common'

import { AgentModule } from 'common/agent'

import { IacaCertificatePublicController } from './iaca-certificate.public.controller'
import { MdocIssuerCaController } from './mdoc-issuer-ca.controller'
import { MdocIssuerCaService } from './mdoc-issuer-ca.service'
import { MDOC_ISSUER_CA_SERVICE } from './mdoc-issuer-ca.tokens'

@Module({
  imports: [AgentModule],
  controllers: [MdocIssuerCaController, IacaCertificatePublicController],
  providers: [MdocIssuerCaService, { provide: MDOC_ISSUER_CA_SERVICE, useExisting: MdocIssuerCaService }],
  exports: [MdocIssuerCaService, MDOC_ISSUER_CA_SERVICE],
})
export class MdocIssuerCaModule {}
