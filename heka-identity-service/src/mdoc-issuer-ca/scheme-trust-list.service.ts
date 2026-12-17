import type { GenericRecord, Kms, X509ExtendedKeyUsage } from '@credo-ts/core'
import type { TrustedEntity, TrustedEntityService } from '@owf/eudi-lote'

import { TypedArrayEncoder, X509Certificate } from '@credo-ts/core'
import { Inject, Injectable, NotFoundException } from '@nestjs/common'
import { signJades } from '@owf/eudi-jades'
import { assertValidLote, createLote, service as loteService } from '@owf/eudi-lote'
import { ServiceStatus } from '@owf/eudi-tl'

import { Agent, AGENT_TOKEN } from 'common/agent'
import { InjectLogger, Logger } from 'common/logger'
import { readSdJwtIssuerRegistry } from 'sdjwt-vc-issuer'
import { ManagedCertificateService, X509SignerService } from 'x509-signing'

import { SchemeTrustListIndexDto } from './dto/scheme-trust-list.dto'
import { EU_LOTE_SERVICE_TYPE, EU_TL_SERVICE_TYPE } from './eu-service-types'
import { readIacaRegistry } from './iaca-registry'

/** The scheme lists this service publishes, one per entity role (mirrors the one-list-per-type EU model). */
export const SCHEME_LIST_IDS = ['eaa-providers', 'wrpac-providers'] as const
export type SchemeListId = (typeof SCHEME_LIST_IDS)[number]

/** Media type of a signed list: a compact JWS (RFC 7515), which is what a compact JAdES signature is. */
export const TRUST_LIST_MIME_TYPE = 'application/jose'

/**
 * Heka **scheme identifiers**. This is a *scheme operator's* list (Heka vouching for its own
 * ecosystem), NOT a Commission list: the EU `LoTEType` / `StatusDeterminationApproach` /
 * `SchemeTypeCommunityRules` URIs are deliberately not claimed, only the ETSI service-type vocabulary is.
 */
export const HEKA_LOTE = {
  type: {
    'eaa-providers': 'https://heka.id/trust/lote/type/scheme-eaa-providers',
    'wrpac-providers': 'https://heka.id/trust/lote/type/scheme-wrpac-providers',
  } as Record<SchemeListId, string>,
  statusDeterminationApproach: 'https://heka.id/trust/lote/status-determination/listed-is-granted',
  schemeTypeCommunityRules: 'https://heka.id/trust/lote/scheme-rules',
  membershipExtension: 'https://heka.id/trust/lote/ext/scheme-membership',
} as const

/** Where an entry comes from — the provenance a consumer can show ("trusted via the Heka ecosystem"). */
export type SchemeMembershipOrigin = 'tenant' | 'partner' | 'operator'

/** `ServiceInformationExtensions[]` entry describing the scheme membership of a listed service. */
export interface SchemeMembershipExtension {
  type: typeof HEKA_LOTE.membershipExtension
  origin: SchemeMembershipOrigin
  /** Credential formats the listed certificate signs. */
  formats?: ('mso_mdoc' | 'dc+sd-jwt')[]
  /** mdoc doctypes the listed IACA is authoritative for. */
  docTypes?: string[]
}

/**
 * ETSI TS 119 612's extended key usage for trusted list signing, `id-tsl-kp-tslSigning`. The service root also
 * issues the tenants' issuer certificates and the request signers, so a wallet that trusts the root accepts a list
 * only from a signer with this usage, and only the list signer's certificate carries it. Credo's enum of extended
 * key usages lacks the OID; Credo writes it as given.
 */
export const TSL_SIGNING_EXTENDED_KEY_USAGE = '0.4.0.2231.3.0' as X509ExtendedKeyUsage

const SIGNER_RECORD_TYPE = 'scheme-trust-list-signer'
const SIGNER_COMMON_NAME = 'Heka Scheme Trust List Signer'
const SIGNER_VALIDITY_DAYS = 365
const MS_PER_DAY = 24 * 60 * 60 * 1000
// A list's NextUpdate is a week after its issue, well inside the 6-month maximum LoTE validity (ETSI TS 119 602).
const NEXT_UPDATE_DAYS = 7
// An unchanged list is re-signed a day after its issue, so a served list has six days or more before its NextUpdate:
// the wallet refreshes daily and treats a list past its NextUpdate as absent. A content change re-signs at once.
const RESIGN_AFTER_DAYS = 1
const LANG = 'en'

interface CachedList {
  jws: string
  contentKey: string
  resignAtMs: number
}

interface TenantEntry {
  name: string
  services: TrustedEntityService[]
}

/**
 * Publishes the **Heka scheme trust lists** — ETSI TS 119 602 LoTEs signed as compact JAdES Baseline B
 * signatures (ES256, `x5c` = a dedicated list-signer leaf under the service root CA, the only certificate the
 * service issues with the trusted list signing usage, {@link TSL_SIGNING_EXTENDED_KEY_USAGE}) of the anchors
 * **Heka is scheme operator for**, one list per entity role:
 *
 *  - `eaa-providers` — the tenants' issuer certificates (mdoc IACAs from the IACA registry, SD-JWT VC
 *    issuer leaves from the SD-JWT issuer registry; one entity per tenant) plus the operator-curated
 *    partner anchors (`TRUST_LIST_PARTNER_CERTIFICATES`), all as TS 119 612 `EAA` services;
 *  - `wrpac-providers` — the service root CA as the scheme's access-certificate authority
 *    (`WRPAC/Issuance`): it anchors the verifiers' request-signing leaves.
 *
 * Nothing derived from an upstream (EU) list is ever republished — the wallet consumes those directly;
 * the `/trust-list` index only carries discovery **pointers** to them. Each entry carries a
 * {@link SchemeMembershipExtension} with its origin, so a consumer can display provenance.
 *
 * Freshness: a list is rebuilt when its content changes (registry / root / config) or a day after its issue,
 * otherwise the cached JWS is served.
 */
@Injectable()
export class SchemeTrustListService {
  private readonly cache = new Map<SchemeListId, CachedList>()
  private readonly building = new Map<SchemeListId, Promise<string>>()

  public constructor(
    @Inject(AGENT_TOKEN) private readonly agent: Agent,
    private readonly managedCertificateService: ManagedCertificateService,
    private readonly x509SignerService: X509SignerService,
    @InjectLogger(SchemeTrustListService) private readonly logger: Logger,
  ) {}

  /** The discovery index: the lists served here plus the configured external pointers. */
  public getIndex(): SchemeTrustListIndexDto {
    return {
      schemeOperator: this.agent.agencyConfig.trustListSchemeOperator,
      lists: SCHEME_LIST_IDS.map((id) => ({
        id,
        loteType: HEKA_LOTE.type[id],
        path: `/trust-list/${id}`,
        mimeType: TRUST_LIST_MIME_TYPE,
      })),
      pointers: this.agent.agencyConfig.trustListPointers,
    }
  }

  public isListId(value: string): value is SchemeListId {
    return (SCHEME_LIST_IDS as readonly string[]).includes(value)
  }

  /** The current signed LoTE of one scheme list, a compact JAdES signature. */
  public async getList(listId: string): Promise<string> {
    if (!this.isListId(listId)) {
      throw new NotFoundException(`Unknown trust list '${listId}' (available: ${SCHEME_LIST_IDS.join(', ')})`)
    }
    const entities = await this.collectEntities(listId)
    const contentKey = this.contentKey(entities)
    const cached = this.cache.get(listId)
    if (cached && cached.contentKey === contentKey && Date.now() < cached.resignAtMs) {
      return cached.jws
    }
    const inFlight = this.building.get(listId)
    if (inFlight) return inFlight

    const build = this.build(listId, entities, contentKey).finally(() => {
      this.building.delete(listId)
    })
    this.building.set(listId, build)
    return build
  }

  private async build(listId: SchemeListId, entities: TrustedEntity[], contentKey: string): Promise<string> {
    const signer = await this.ensureSigner()
    const sequenceNumber = await this.nextSequenceNumber(signer.record, listId)
    const now = new Date()
    const operator = this.agent.agencyConfig.trustListSchemeOperator

    const lote = createLote(
      {
        LoTEType: HEKA_LOTE.type[listId],
        SchemeOperatorName: [{ lang: LANG, value: operator }],
        SchemeName: [{ lang: LANG, value: `${operator} scheme — ${listId}` }],
        StatusDeterminationApproach: HEKA_LOTE.statusDeterminationApproach,
        SchemeTypeCommunityRules: [{ lang: LANG, uriValue: HEKA_LOTE.schemeTypeCommunityRules }],
        LoTESequenceNumber: sequenceNumber,
        ListIssueDateTime: now.toISOString(),
        NextUpdate: new Date(now.getTime() + NEXT_UPDATE_DAYS * MS_PER_DAY).toISOString(),
      },
      entities,
    )
    // Never publish a list that does not validate against the TS 119 602 schema.
    assertValidLote(lote)

    // TS 119 602 signs a list as a compact JAdES Baseline B signature: the package writes `alg`, `x5c` and the
    // claimed signing time `iat`, and no `typ`.
    const { jws } = await signJades({
      payload: lote,
      signer: { method: 'x5c', alg: 'ES256', x5c: signer.chainBase64 }, // the signer leaf, without the service root
      signJwsCallback: async (_jwsSigner, { signingInputBytes }) => {
        const { signature } = await this.agent.kms.sign({
          keyId: signer.keyId,
          algorithm: 'ES256',
          data: signingInputBytes,
        })
        return { signature: TypedArrayEncoder.toBase64Url(signature), signerJwk: signer.publicJwk }
      },
    })

    this.cache.set(listId, { jws, contentKey, resignAtMs: now.getTime() + RESIGN_AFTER_DAYS * MS_PER_DAY })
    this.logger.info({ listId, sequenceNumber, entities: entities.length }, 'Scheme trust list rebuilt')
    return jws
  }

  // ── Entities ───────────────────────────────────────────────────────────────

  private async collectEntities(listId: SchemeListId): Promise<TrustedEntity[]> {
    return listId === 'eaa-providers' ? this.eaaProviderEntities() : this.wrpacProviderEntities()
  }

  /** One entity per tenant (IACA and/or SD-JWT issuer certificates) + one per curated partner anchor. */
  private async eaaProviderEntities(): Promise<TrustedEntity[]> {
    const byTenant = new Map<string, TenantEntry>()
    const tenantEntry = (tenantContextId: string, name: string): TenantEntry => {
      let entry = byTenant.get(tenantContextId)
      if (!entry) {
        entry = { name, services: [] }
        byTenant.set(tenantContextId, entry)
      }
      return entry
    }

    for (const iaca of await readIacaRegistry(this.agent)) {
      const entry = tenantEntry(iaca.tenantContextId ?? iaca.certificateBase64, iaca.authorityName)
      entry.services.push(
        this.service('mdoc issuer CA (IACA)', EU_TL_SERVICE_TYPE.eaa, iaca.certificateBase64, {
          origin: 'tenant',
          formats: ['mso_mdoc'],
          docTypes: [iaca.docType],
        }),
      )
    }
    for (const issuer of await readSdJwtIssuerRegistry(this.agent)) {
      const entry = tenantEntry(issuer.tenantContextId, issuer.issuerUrl)
      entry.services.push(
        this.service(`SD-JWT VC issuer (${issuer.issuerUrl})`, EU_TL_SERVICE_TYPE.eaa, issuer.certificateBase64, {
          origin: 'tenant',
          formats: ['dc+sd-jwt'],
        }),
      )
    }

    const entities: TrustedEntity[] = [...byTenant.values()].map((entry) => this.entity(entry.name, entry.services))
    // Parsed and checked at startup; read again only for the name of the entity
    for (const certificateBase64 of this.agent.agencyConfig.trustListPartnerCertificates) {
      const { subject } = X509Certificate.fromEncodedCertificate(certificateBase64).data
      entities.push(
        this.entity(subject || 'Partner issuer CA', [
          this.service('Partner issuer CA trust anchor', EU_TL_SERVICE_TYPE.eaa, certificateBase64, {
            origin: 'partner',
          }),
        ]),
      )
    }
    return entities
  }

  /** The service root CA as the scheme's access-certificate authority (empty until the root exists). */
  private async wrpacProviderEntities(): Promise<TrustedEntity[]> {
    const root = await this.x509SignerService.getServiceRootCertificate()
    if (!root) return []
    return [
      this.entity(this.agent.agencyConfig.trustListSchemeOperator, [
        this.service(
          'Access certificate authority (service root CA)',
          EU_LOTE_SERVICE_TYPE.wrpacIssuance,
          root.certificateBase64,
          {
            origin: 'operator',
          },
        ),
      ]),
    ]
  }

  private entity(name: string, services: TrustedEntityService[]): TrustedEntity {
    return {
      TrustedEntityInformation: {
        TEName: [{ lang: LANG, value: name }],
        // Contact details are not part of the registries — empty arrays are the schema-valid "not provided".
        TEAddress: { TEPostalAddress: [], TEElectronicAddress: [] },
      },
      TrustedEntityServices: services,
    }
  }

  private service(
    name: string,
    serviceType: string,
    certificateBase64: string,
    membership: Omit<SchemeMembershipExtension, 'type'>,
  ): TrustedEntityService {
    const extension: SchemeMembershipExtension = { type: HEKA_LOTE.membershipExtension, ...membership }
    // The status is TS 119 612's 'granted' (clause 5.5.4). The EU profiles omit the status ("listed is granted"); the
    // readers of these lists accept both forms.
    return loteService()
      .name(name, LANG)
      .type(serviceType)
      .status(ServiceStatus.Granted)
      .addCertificate(certificateBase64)
      .addExtension(extension)
      .build()
  }

  /** Stable key of a list's content (the certificates it vouches for), so unchanged content is served from cache. */
  private contentKey(entities: TrustedEntity[]): string {
    return entities
      .flatMap((entity) =>
        entity.TrustedEntityServices.flatMap((entityService) =>
          (entityService.ServiceInformation.ServiceDigitalIdentity.X509Certificates ?? []).map(
            (certificate) => `${entityService.ServiceInformation.ServiceTypeIdentifier ?? ''}|${certificate.val}`,
          ),
        ),
      )
      .sort()
      .join('\n')
  }

  // ── Signer ─────────────────────────────────────────────────────────────────

  /**
   * The service-wide list signer (global store): a service-root-signed leaf with the trusted list signing usage,
   * managed (provisioned, auto-renewed) by {@link ManagedCertificateService} under the global agent's root context.
   * A stored signer certificate without that usage is replaced at the next use. The backing record also carries the
   * per-list LoTE sequence counters (preserved across renewals and replacements).
   */
  private async ensureSigner(): Promise<{
    keyId: string
    publicJwk: Kms.KmsJwkPublic
    chainBase64: string[]
    record: GenericRecord
  }> {
    const managed = await this.managedCertificateService.ensureCertificate(this.agent.context, {
      recordType: SIGNER_RECORD_TYPE,
      commonName: SIGNER_COMMON_NAME,
      extendedKeyUsages: [TSL_SIGNING_EXTENDED_KEY_USAGE],
      validityDays: SIGNER_VALIDITY_DAYS,
    })
    return {
      keyId: managed.keyId,
      publicJwk: managed.certificate.publicJwk.toJson(),
      chainBase64: managed.chain.map((certificate) => certificate.toString('base64')),
      record: managed.record,
    }
  }

  /** Monotonic per-list `LoTESequenceNumber`, persisted on the signer record. */
  private async nextSequenceNumber(record: GenericRecord, listId: SchemeListId): Promise<number> {
    const content = record.content as { loteSequenceNumbers?: Partial<Record<SchemeListId, number>> }
    const next = (content.loteSequenceNumbers?.[listId] ?? 0) + 1
    record.content = { ...record.content, loteSequenceNumbers: { ...content.loteSequenceNumbers, [listId]: next } }
    await this.agent.genericRecords.update(record)
    return next
  }
}
