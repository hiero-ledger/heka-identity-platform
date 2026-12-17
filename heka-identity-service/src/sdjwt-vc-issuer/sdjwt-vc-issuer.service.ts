import type { AgentContext, X509Certificate } from '@credo-ts/core'

import { getDomainFromUrl } from '@credo-ts/core'
import { ConflictException, Inject, Injectable } from '@nestjs/common'
import { Mutex } from 'async-mutex'

import { Agent, AGENT_TOKEN } from 'common/agent'
import { ManagedCertificateService } from 'x509-signing'

import { SDJWT_ISSUER_REGISTRY_RECORD_TYPE, SdJwtIssuerRegistryEntry } from './sdjwt-issuer-registry'

const RECORD_TYPE = 'sdjwt-vc-issuer'

/**
 * Provisions and loads the **SD-JWT VC x5c issuer** certificates (HAIP, opt-in), one per tenant and
 * OpenID4VCI issuer. The certificate is a leaf signed by the service root CA (so the wallet trusts the
 * same root it uses for the scheme trust lists), carrying the issuer's credential issuer identifier as a
 * URI SAN; the credential `iss` is that identifier, which a verifier matches against the SAN.
 *
 * This is a **distinct trust domain** from the mdoc IACA/DSC chain and from the verifier request-signing
 * leaves: a plain DigitalSignature leaf, **no** MdlDs EKU.
 *
 * Key/cert lifecycle (provision, 30-day renewal) is delegated to {@link ManagedCertificateService}; the record is
 * keyed by the issuer identifier, so every issuer of a tenant has its own identity. An issuer identifier has one
 * holder across tenants: the scheme trust list names one issuer per `iss`.
 */
@Injectable()
export class SdJwtVcIssuerService {
  // The holder check, the certificate and its registry entry of one issuer identifier run under one lock, across
  // tenants: two first calls would otherwise leave two registry entries, or two holders of one identifier.
  private readonly issuerMutexes = new Map<string, Mutex>()

  public constructor(
    @Inject(AGENT_TOKEN) private readonly agent: Agent,
    private readonly managedCertificateService: ManagedCertificateService,
  ) {}

  /**
   * The x5c chain (the issuer leaf, without the service root) and the `iss` for signing an SD-JWT VC of
   * the issuer whose credential issuer identifier (`credential_issuer` of its metadata) is `issuerUrl`.
   * Lazily provisions/reissues the certificate. Refused with a 409 when another tenant holds `issuerUrl` in the
   * registry: no certificate is issued then.
   */
  public loadIssuerCertificateChain(
    agentContext: AgentContext,
    issuerUrl: string,
  ): Promise<{ certificateChain: X509Certificate[]; issuerUrl: string }> {
    return this.runExclusiveForIssuer(issuerUrl, async () => {
      await this.assertNoOtherHolder(agentContext.contextCorrelationId, issuerUrl)
      const { chain } = await this.managedCertificateService.ensureCertificate(agentContext, {
        recordType: RECORD_TYPE,
        tags: { issuerUrl },
        commonName: getDomainFromUrl(issuerUrl),
        sanUri: issuerUrl,
      })
      await this.mirrorToRegistry(agentContext, issuerUrl, chain[0])
      return { certificateChain: chain, issuerUrl }
    })
  }

  /** A certificate names its issuer identifier as SAN URI; a second tenant's certificate would make it ambiguous. */
  private async assertNoOtherHolder(tenantContextId: string, issuerUrl: string): Promise<void> {
    const entries = await this.agent.genericRecords.findAllByQuery({
      recordType: SDJWT_ISSUER_REGISTRY_RECORD_TYPE,
      issuerUrl,
    })
    const held = entries.some(
      (entry) => (entry.content as unknown as SdJwtIssuerRegistryEntry).tenantContextId !== tenantContextId,
    )
    if (held) {
      throw new ConflictException(
        `The credential issuer identifier ${issuerUrl} belongs to an issuer of another wallet, so no SD-JWT VC issuer certificate can name it. Use another issuer id.`,
      )
    }
  }

  private async runExclusiveForIssuer<T>(issuerUrl: string, operation: () => Promise<T>): Promise<T> {
    let mutex = this.issuerMutexes.get(issuerUrl)
    if (!mutex) {
      mutex = new Mutex()
      this.issuerMutexes.set(issuerUrl, mutex)
    }
    try {
      return await mutex.runExclusive(operation)
    } finally {
      if (!mutex.isLocked()) {
        this.issuerMutexes.delete(issuerUrl)
      }
    }
  }

  /**
   * Mirror the issuer's public leaf to the global SD-JWT issuer registry (keyed by context id and issuer),
   * so the scheme trust list can enumerate the issuer identities across isolated tenant stores.
   * Keys never leave the tenant store — only the public certificate is copied; unchanged certificates
   * are not rewritten.
   */
  private async mirrorToRegistry(agentContext: AgentContext, issuerUrl: string, leaf: X509Certificate): Promise<void> {
    const tenantContextId = agentContext.contextCorrelationId
    const content: SdJwtIssuerRegistryEntry = {
      tenantContextId,
      issuerUrl,
      certificateBase64: leaf.toString('base64'),
      notAfter: leaf.data.notAfter.toISOString(),
    }
    const tags = { recordType: SDJWT_ISSUER_REGISTRY_RECORD_TYPE, tenantContextId, issuerUrl }
    const existing = (await this.agent.genericRecords.findAllByQuery(tags))[0]
    if (existing) {
      const current = existing.content as unknown as SdJwtIssuerRegistryEntry
      if (current.certificateBase64 === content.certificateBase64) return
      existing.content = { ...content }
      await this.agent.genericRecords.update(existing)
    } else {
      await this.agent.genericRecords.save({ content: { ...content }, tags })
    }
  }
}
