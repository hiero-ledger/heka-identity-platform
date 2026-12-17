import type { TrustSource } from './verifier-trust-sources/trust-source'
import type {
  AgentContext,
  TrustedIssuersForVerificationContext,
  TrustedIssuersForVerificationResult,
  TrustedIssuerX509,
  VerificationSigner,
} from '@credo-ts/core'
import type { OpenId4VcVerificationTypes } from '@credo-ts/openid4vc'

import { ClaimFormat, Mdoc } from '@credo-ts/core'
import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common'

import { Agent, AGENT_TOKEN } from 'common/agent'
import { InjectLogger, Logger } from 'common/logger'
import { X509SignerService } from 'x509-signing'

import { EuTrustAnchorIngestionService } from './eu-trust-anchor-ingestion.service'
import { ConfigTrustSource } from './verifier-trust-sources/config-trust-source'
import { EuListTrustSource } from './verifier-trust-sources/eu-list-trust-source'
import { RegistryTrustSource } from './verifier-trust-sources/registry-trust-source'

/** The anchor sources the service consults when it verifies credentials in its relying-party role. */
export type VerifierTrustSource = 'registry' | 'config' | 'lotl' | 'lote'
export const VERIFIER_TRUST_SOURCES: readonly VerifierTrustSource[] = ['registry', 'config', 'lotl', 'lote']

/**
 * How soon the EU lists are loaded again after a run in which a source could load nothing at all, when the regular
 * interval is longer: the usual cause is a network that was not up yet, and a day without the lists is a long time.
 */
export const TRUST_REFRESH_RETRY_MS = 15 * 60 * 1000

/** What Credo tells its trust hook about one verification, with the verification types of its OpenID4VC module. */
export type VerificationTrustContext = TrustedIssuersForVerificationContext<
  VerificationSigner,
  OpenId4VcVerificationTypes
>

/**
 * Whom the identity service trusts **as a relying party**: the answer to Credo's `getTrustedIssuersForVerification`
 * hook, which the root agent and every tenant agent ask before they verify a signature.
 *
 * - A credential signed under an X.509 certificate chain (an mdoc, an SD-JWT VC with `x5c`) is checked against the
 *   issuers of the sources that `VERIFIER_TRUST_SOURCES` enables, and against nothing else. With no issuer from any
 *   source the answer is an empty list, and Credo rejects the credential.
 * - Everything else is left to Credo: a credential signed with a DID, and the signatures that are not credentials
 *   (request objects, key and client attestations, issuer metadata, mdoc reader authentication).
 *
 * The sources (`verifier-trust-sources/`): `registry`, the tenants' own issuers; `config`, the partner certificates
 * of the configuration; `lotl` and `lote`, the EU trust lists. Trust is deployment-wide: an issuer a source trusts is
 * trusted in every tenant's verifications.
 *
 * The EU lists are loaded at start and every `VERIFIER_TRUST_REFRESH_SECONDS`, outside the verifications, and after
 * {@link TRUST_REFRESH_RETRY_MS} when a source could load nothing. Only a verification that arrives before the first
 * load has finished waits for it.
 */
@Injectable()
export class VerifierTrustAnchorService implements OnModuleInit, OnModuleDestroy {
  /** The enabled sources, in a fixed order: when two of them trust one certificate, the first one's entry applies. */
  private readonly sources: TrustSource[]
  private readonly pidCredentialTypes: ReadonlySet<string>
  private firstLoad: Promise<boolean> | null = null
  private refreshing: Promise<boolean> | null = null
  private refreshTimer: NodeJS.Timeout | null = null
  private destroyed = false

  public constructor(
    @Inject(AGENT_TOKEN) private readonly agent: Agent,
    x509SignerService: X509SignerService,
    ingestion: EuTrustAnchorIngestionService,
    @InjectLogger(VerifierTrustAnchorService) private readonly logger: Logger,
  ) {
    const { verifierTrustSources, trustListPartnerCertificates, euPidCredentialTypes } = agent.agencyConfig
    const create: Record<VerifierTrustSource, () => TrustSource> = {
      registry: () => new RegistryTrustSource(agent, x509SignerService),
      config: () => new ConfigTrustSource(trustListPartnerCertificates),
      lotl: () => new EuListTrustSource('lotl', () => ingestion.ingestLotl(), logger),
      lote: () => new EuListTrustSource('lote', () => ingestion.ingestLote(), logger),
    }
    this.sources = VERIFIER_TRUST_SOURCES.filter((name) => verifierTrustSources.includes(name)).map((name) =>
      create[name](),
    )
    this.pidCredentialTypes = new Set(euPidCredentialTypes)
  }

  public onModuleInit(): void {
    if (!this.sources.some((source) => 'refresh' in source)) return
    // Start loading now, so that the first verification rarely has to wait, and keep the lists fresh from then on
    void this.scheduleNextAfter(this.loadOnce())
  }

  public onModuleDestroy(): void {
    this.destroyed = true
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer)
      this.refreshTimer = null
    }
  }

  /**
   * Credo's trust hook. For an X.509-signed credential the result is always a list, never `undefined`: Credo would
   * take `undefined` as "ask the next layer", and there must be none below this one.
   */
  public async getTrustedIssuersForVerification(
    _agentContext: AgentContext,
    { signer, verification }: VerificationTrustContext,
  ): Promise<TrustedIssuersForVerificationResult<TrustedIssuerX509> | undefined> {
    if (signer.method !== 'x509') return undefined
    // Credo's OpenID4VP verifier asks about a presented credential as `openId4VpCredential`. For an mdoc that is the
    // only question it asks, and an answer of `undefined` would leave the mdoc with an empty trust list.
    if (verification.type !== 'credential' && verification.type !== 'openId4VpCredential') return undefined

    const { credential } = verification
    const isMdoc = credential instanceof Mdoc
    // An mdoc's doctype or an SD-JWT VC's vct. Any other credential has no type here and is not a PID.
    const credentialType = isMdoc
      ? credential.docType
      : credential.claimFormat === ClaimFormat.SdJwtDc
        ? credential.payload.vct
        : undefined
    const isPid = typeof credentialType === 'string' && this.pidCredentialTypes.has(credentialType)

    await this.loadOnce()
    const trustedIssuers: TrustedIssuerX509[] = []
    for (const source of this.sources) {
      trustedIssuers.push(...(await source.trustedIssuers({ isMdoc, isPid })))
    }
    return { trustedIssuers }
  }

  /**
   * Refresh every source that loads from outside, one after the other: an XML list takes a few hundred megabytes
   * while it is read. Callers at the same time share one run. Never rejects, as verifications wait for the first run.
   * Resolves to `false` when a source could load nothing at all.
   */
  public refresh(): Promise<boolean> {
    this.refreshing ??= (async () => {
      let everySourceLoaded = true
      for (const source of this.sources) {
        if (!source.refresh) continue
        // A source keeps what it has when its own refresh fails; this is for a failure it did not foresee
        const loaded = await source.refresh().catch((error: unknown) => {
          this.logger.error({ err: error }, 'Verifier trust: a source failed to refresh')
          return false
        })
        everySourceLoaded &&= loaded
      }
      return everySourceLoaded
    })().finally(() => {
      this.refreshing = null
    })
    return this.refreshing
  }

  /** The first load, which every verification waits for. Later refreshes run beside the verifications. */
  private loadOnce(): Promise<boolean> {
    this.firstLoad ??= this.refresh()
    return this.firstLoad
  }

  /** Each run schedules the next: at the regular interval, or sooner when a source could load nothing. */
  private async scheduleNextAfter(run: Promise<boolean>): Promise<void> {
    const everySourceLoaded = await run
    if (this.destroyed) return
    const intervalMs = this.agent.agencyConfig.verifierTrustRefreshSeconds * 1000
    this.refreshTimer = setTimeout(
      () => void this.scheduleNextAfter(this.refresh()),
      everySourceLoaded ? intervalMs : Math.min(intervalMs, TRUST_REFRESH_RETRY_MS),
    )
    this.refreshTimer.unref()
  }
}
