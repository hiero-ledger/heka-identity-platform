import { randomBytes } from 'node:crypto'

import {
  GenericRecord,
  getDomainFromUrl,
  Hasher,
  Kms,
  X509Certificate,
  X509ExtendedKeyUsage,
  X509KeyUsage,
} from '@credo-ts/core'
import { Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common'
import { createAccessCertificate } from '@owf/eudi-access-certificate'
import { Mutex } from 'async-mutex'

import { Agent, AGENT_TOKEN, TenantAgent } from 'common/agent'

import { toPlainBytes } from './plain-bytes'
import {
  ProvisionX509SignerOptions,
  X509ClientIdPrefix,
  X509Signer,
  X509_SIGNER_MAX_VALIDITY_DAYS,
} from './x509-signer.types'

const RECORD_TYPE = 'x509-signer'
const ROOT_CA_RECORD_TYPE = 'x509-service-root-ca'
const ROOT_CA_COMMON_NAME = 'Heka Verifier Root CA'
const DEFAULT_VALIDITY_DAYS = 365
const ROOT_CA_VALIDITY_DAYS = 365 * 10
// Back-date notBefore to tolerate clock skew between verifier and holder.
const CLOCK_SKEW_MS = 5 * 60 * 1000
const MS_PER_DAY = 24 * 60 * 60 * 1000

// The root is created by the first certificate the service issues, which the public `GET /trust-list/*` can reach:
// two first requests at once must not create two roots. One lock for the process; it does not cover other instances.
const SERVICE_ROOT_LOCK = new Mutex()

type StoredSigner = Omit<X509Signer, 'id'>
type StoredRootCa = { keyId: string; certificateBase64: string; createdAt: string }
type ServiceRootCa = { certificate: X509Certificate; keyId: string; certificateBase64: string }

/** A random certificate serial number of 16 octets, as hex. */
function randomSerialNumber(): string {
  const bytes = randomBytes(16)
  // A serial number is a positive integer: the sign bit is cleared and the first octet kept non-zero
  bytes[0] = Math.max(bytes[0] & 0x7f, 1)
  return bytes.toString('hex')
}

/**
 * Provisions and loads per-tenant X.509 request signers.
 *
 * A signer is a P-256 key in the tenant's KMS and a certificate for it, issued by the service-wide root CA
 * and persisted in the tenant agent's `genericRecords` (Askar, per-tenant). The certificate is an
 * ETSI TS 119 411-8 access certificate that names the operator's organisation, for `x509_hash` and
 * `x509_san_dns` alike: a wallet pins the leaf, or trusts the service root.
 */
@Injectable()
export class X509SignerService {
  // The global (agency) agent holds the service-wide root CA key — a service-level Askar store,
  // distinct from any tenant. Every signer certificate is signed with it.
  public constructor(@Inject(AGENT_TOKEN) private readonly agent: Agent) {}

  public async provision(tenantAgent: TenantAgent, options: ProvisionX509SignerOptions = {}): Promise<X509Signer> {
    if (
      options.validityDays !== undefined &&
      (!Number.isInteger(options.validityDays) ||
        options.validityDays < 1 ||
        options.validityDays > X509_SIGNER_MAX_VALIDITY_DAYS)
    ) {
      throw new UnprocessableEntityException(
        `validityDays must be a whole number of days between 1 and ${X509_SIGNER_MAX_VALIDITY_DAYS}`,
      )
    }
    const clientIdPrefix: X509ClientIdPrefix = options.clientIdPrefix ?? 'x509_hash'
    const validityDays = options.validityDays ?? DEFAULT_VALIDITY_DAYS

    const now = Date.now()
    const notBefore = new Date(now - CLOCK_SKEW_MS)
    const notAfter = new Date(now + validityDays * MS_PER_DAY)

    const rootCa = await this.ensureServiceRootCa()
    // A leaf outliving its CA fails chain validation as soon as the root expires — refuse it up front.
    const rootNotAfter = rootCa.certificate.data.notAfter
    if (notAfter > rootNotAfter) {
      throw new UnprocessableEntityException(
        `validityDays exceeds the service root CA lifetime (the root expires ${rootNotAfter.toISOString()})`,
      )
    }

    const key = await tenantAgent.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const certificate = await this.issueAccessCertificate({
      rootCa,
      subjectPublicKey: key.publicJwk,
      // A wallet compares an `x509_san_dns` client id with the host of the response URL, which Credo builds
      // from the verifier module's base URL.
      sanDnsName:
        clientIdPrefix === 'x509_san_dns'
          ? getDomainFromUrl(this.agent.agencyConfig.oidConfig.verificationEndpoint)
          : undefined,
      notBefore,
      notAfter,
    })
    // The cert bytes don't carry the KMS key id; bind it to the TENANT key so Credo signs requests with it.
    certificate.keyId = key.keyId

    return this.persistSigner(tenantAgent, {
      certificate,
      keyId: key.keyId,
      clientIdPrefix,
      notAfter: certificate.data.notAfter,
      makeDefault: options.makeDefault,
    })
  }

  /**
   * Load a signing certificate ready for use as an `x5c` request signer: the stored certificate is
   * parsed and its KMS keyId re-attached (`fromEncodedCertificate` does not restore it). Throws when
   * no matching identity has been provisioned — there is no silent provisioning. An explicit
   * `certificateId` must name one of the tenant's request-signing records: any other generic record
   * (an IACA, a DSC, an SD-JWT issuer certificate) is "not found", never signed with. A signer of the
   * other clientIdPrefix and an expired certificate are refused: a wallet would reject either request.
   */
  public async loadSigningCertificate(
    tenantAgent: TenantAgent,
    { clientIdPrefix, certificateId }: { clientIdPrefix: X509ClientIdPrefix; certificateId?: string },
  ): Promise<X509Certificate> {
    const record = certificateId
      ? (await this.requireSignerRecord(tenantAgent, certificateId)).record
      : await this.findDefaultRecord(tenantAgent, clientIdPrefix)

    if (!record) {
      throw new UnprocessableEntityException(
        `No X.509 signer found for clientIdPrefix '${clientIdPrefix}'. Provision one first.`,
      )
    }
    const content = record.content as unknown as StoredSigner
    if (certificateId && content.clientIdPrefix !== clientIdPrefix) {
      throw new UnprocessableEntityException(
        `X.509 signer '${record.id}' is an ${content.clientIdPrefix} signer, but the request asks for clientIdPrefix '${clientIdPrefix}'`,
      )
    }

    const certificate = X509Certificate.fromEncodedCertificate(content.certificateBase64)
    const { notAfter } = certificate.data
    if (notAfter.getTime() <= Date.now()) {
      throw new UnprocessableEntityException(
        `The certificate of X.509 signer '${record.id}' expired on ${notAfter.toISOString()}. Rotate the signer or choose another one.`,
      )
    }
    certificate.keyId = content.keyId
    return certificate
  }

  /** List the tenant's provisioned signers. */
  public async list(tenantAgent: TenantAgent): Promise<X509Signer[]> {
    const records = await tenantAgent.genericRecords.findAllByQuery({ recordType: RECORD_TYPE })
    return records.map((record) => ({ id: record.id, ...(record.content as unknown as StoredSigner) }))
  }

  /** Get one signer by id. Throws NotFound when it is absent or not a signer record. */
  public async get(tenantAgent: TenantAgent, id: string): Promise<X509Signer> {
    const { record, content } = await this.requireSignerRecord(tenantAgent, id)
    return { id: record.id, ...content }
  }

  /**
   * Make this identity the default for its clientIdPrefix (clearing the previous default). The
   * per-clientIdPrefix default is what `loadSigningCertificate` falls back to when a request omits
   * a certificateId.
   */
  public async setDefault(tenantAgent: TenantAgent, id: string): Promise<X509Signer> {
    const { record, content } = await this.requireSignerRecord(tenantAgent, id)
    await this.clearDefault(tenantAgent, content.clientIdPrefix)
    record.content = { ...record.content, isDefault: true }
    record.setTag('isDefault', 'true')
    await tenantAgent.genericRecords.update(record)
    return { id: record.id, ...(record.content as unknown as StoredSigner) }
  }

  /**
   * Rotate a signer: reissue a fresh key + certificate with the same clientIdPrefix, inheriting the
   * default flag, then retire the old record and its KMS key. Returns the new identity. The new leaf
   * chains to the same service root, so a wallet that trusts the root needs no change; a wallet that
   * pins the leaf (`x509_hash`) needs the new fingerprint.
   */
  public async rotate(
    tenantAgent: TenantAgent,
    id: string,
    options: { validityDays?: number } = {},
  ): Promise<X509Signer> {
    const { record, content } = await this.requireSignerRecord(tenantAgent, id)
    const replacement = await this.provision(tenantAgent, {
      clientIdPrefix: content.clientIdPrefix,
      makeDefault: content.isDefault,
      validityDays: options.validityDays,
    })
    await this.deleteRecordAndKey(tenantAgent, record, content.keyId)
    return replacement
  }

  /** Delete a signer: remove its record and best-effort delete the backing KMS key. */
  public async delete(tenantAgent: TenantAgent, id: string): Promise<void> {
    const { record, content } = await this.requireSignerRecord(tenantAgent, id)
    await this.deleteRecordAndKey(tenantAgent, record, content.keyId)
  }

  /**
   * The service-wide root CA certificate (base64 DER) + hex fingerprint — the wallet's trust anchor for
   * every certificate the service issues under it. Returns null until the root is created (lazily, with
   * the first certificate).
   */
  public async getServiceRootCertificate(): Promise<{ certificateBase64: string; fingerprint: string } | null> {
    const record = (await this.agent.genericRecords.findAllByQuery({ recordType: ROOT_CA_RECORD_TYPE }))[0]
    if (!record) {
      return null
    }
    const content = record.content as unknown as StoredRootCa
    const certificate = X509Certificate.fromEncodedCertificate(content.certificateBase64)
    const fingerprint = await certificate.getThumbprintInHex(this.agent.context)
    return { certificateBase64: content.certificateBase64, fingerprint }
  }

  /**
   * Issue a certificate for `subjectPublicKey` signed by the service-wide root CA (global store) — a
   * generic service leaf distinct from the request-signing leaves. Used by
   * `ManagedCertificateService` for every service-root-signed identity (the scheme-trust-list signer and
   * the SD-JWT VC issuer), so a wallet that trusts the one long-lived service root can verify them.
   * Returns the leaf (keyId NOT attached — the caller owns the subject key) and the root cert
   * (base64 DER), the trust anchor of the leaf.
   */
  public async issueServiceRootSignedCertificate({
    subjectPublicKey,
    commonName,
    sanDnsName,
    sanUri,
    validityDays = DEFAULT_VALIDITY_DAYS,
    keyUsages = [X509KeyUsage.DigitalSignature],
    extendedKeyUsages = [],
  }: {
    subjectPublicKey: Kms.PublicJwk
    commonName: string
    sanDnsName?: string
    /** Optional SAN URI — set for SD-JWT VC x5c issuer leaves, whose credentials carry it as `iss`. */
    sanUri?: string
    validityDays?: number
    keyUsages?: X509KeyUsage[]
    /** Extended key usages (OIDs); the leaf has no such extension when there are none. */
    extendedKeyUsages?: X509ExtendedKeyUsage[]
  }): Promise<{ certificate: X509Certificate; rootCertificateBase64: string }> {
    const rootCa = await this.ensureServiceRootCa()
    const now = Date.now()
    const subjectAlternativeNames = [
      ...(sanDnsName ? [{ type: 'dns' as const, value: sanDnsName }] : []),
      ...(sanUri ? [{ type: 'url' as const, value: sanUri }] : []),
    ]
    const certificate = await this.agent.x509.createCertificate({
      authorityKey: rootCa.certificate.publicJwk, // signs with the root key (global/service store)
      subjectPublicKey, // the caller's key is the subject; its private key is not used to sign
      issuer: { commonName: ROOT_CA_COMMON_NAME, organizationalUnit: 'Heka' },
      subject: { commonName },
      validity: { notBefore: new Date(now - CLOCK_SKEW_MS), notAfter: new Date(now + validityDays * MS_PER_DAY) },
      extensions: {
        keyUsage: { usages: keyUsages, markAsCritical: true },
        ...(extendedKeyUsages.length > 0 ? { extendedKeyUsage: { usages: extendedKeyUsages } } : {}),
        basicConstraints: { ca: false },
        ...(subjectAlternativeNames.length > 0 ? { subjectAlternativeName: { name: subjectAlternativeNames } } : {}),
        authorityKeyIdentifier: { include: true },
        subjectKeyIdentifier: { include: true },
      },
    })
    return { certificate, rootCertificateBase64: rootCa.certificateBase64 }
  }

  /**
   * Issue the certificate of a request signer: an ETSI TS 119 411-8 access certificate (policy
   * `NCP-l-eudiwrp`) for the operator's organisation, signed on the GLOBAL agent, where the root key lives.
   * The tenant key is only the subject, so its private key never leaves the tenant store. No CRL
   * distribution point is set: the service publishes no CRL, and a verifier would try to fetch it.
   */
  private async issueAccessCertificate({
    rootCa,
    subjectPublicKey,
    sanDnsName,
    notBefore,
    notAfter,
  }: {
    rootCa: ServiceRootCa
    subjectPublicKey: Kms.KmsJwkPublic
    sanDnsName?: string
    notBefore: Date
    notAfter: Date
  }): Promise<X509Certificate> {
    const { certificate } = await createAccessCertificate({
      policy: 'NCP-l-eudiwrp',
      ...this.agent.agencyConfig.accessCertificate,
      dnsNames: sanDnsName ? [sanDnsName] : undefined,
      subjectPublicKey,
      issuerCertificate: rootCa.certificateBase64,
      serialNumber: randomSerialNumber(),
      notBefore,
      notAfter,
      signatureAlgorithm: 'ES256',
      // Gives the leaf a subject key identifier; the authority key identifier comes from the root's own
      hasher: (data, algorithm) => toPlainBytes(Hasher.hash(new Uint8Array(data), algorithm)),
      signer: async (tbsCertificate) => {
        const { signature } = await this.agent.kms.sign({
          keyId: rootCa.keyId,
          algorithm: 'ES256',
          data: tbsCertificate,
        })
        return toPlainBytes(signature)
      },
    })
    return X509Certificate.fromRawCertificate(certificate.der)
  }

  /**
   * Persist a signer to the tenant's genericRecords: resolve default-per-prefix (clearing
   * any prior default), compute the fingerprint, and save.
   */
  private async persistSigner(
    tenantAgent: TenantAgent,
    {
      certificate,
      keyId,
      clientIdPrefix,
      notAfter,
      makeDefault,
    }: {
      certificate: X509Certificate
      keyId: string
      clientIdPrefix: X509ClientIdPrefix
      notAfter: Date
      makeDefault?: boolean
    },
  ): Promise<X509Signer> {
    const isDefault = makeDefault ?? !(await this.findDefaultRecord(tenantAgent, clientIdPrefix))
    if (isDefault) {
      await this.clearDefault(tenantAgent, clientIdPrefix)
    }

    const fingerprint = await certificate.getThumbprintInHex(tenantAgent.context)
    const content: StoredSigner = {
      purpose: 'request-signing',
      clientIdPrefix,
      keyId,
      certificateBase64: certificate.toString('base64'),
      fingerprint,
      isDefault,
      createdAt: new Date().toISOString(),
      notAfter: notAfter.toISOString(),
    }

    const record = await tenantAgent.genericRecords.save({
      content: { ...content },
      tags: {
        recordType: RECORD_TYPE,
        purpose: 'request-signing',
        clientIdPrefix,
        isDefault: isDefault ? 'true' : 'false',
      },
    })

    return { id: record.id, ...content }
  }

  /**
   * Find-or-create the single service-wide root CA (P-256, self-signed, long-lived) in the global
   * agent's store, under the process-wide {@link SERVICE_ROOT_LOCK}.
   */
  private ensureServiceRootCa(): Promise<ServiceRootCa> {
    return SERVICE_ROOT_LOCK.runExclusive(() => this.findOrCreateServiceRootCa())
  }

  private async findOrCreateServiceRootCa(): Promise<ServiceRootCa> {
    const existing = (await this.agent.genericRecords.findAllByQuery({ recordType: ROOT_CA_RECORD_TYPE }))[0]
    if (existing) {
      const content = existing.content as unknown as StoredRootCa
      const certificate = X509Certificate.fromEncodedCertificate(content.certificateBase64)
      certificate.keyId = content.keyId
      return { certificate, keyId: content.keyId, certificateBase64: content.certificateBase64 }
    }

    const key = await this.agent.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const publicJwk = Kms.PublicJwk.fromPublicJwk(key.publicJwk)
    const now = Date.now()
    const certificate = await this.agent.x509.createCertificate({
      authorityKey: publicJwk,
      issuer: { commonName: ROOT_CA_COMMON_NAME, organizationalUnit: 'Heka' },
      validity: {
        notBefore: new Date(now - CLOCK_SKEW_MS),
        notAfter: new Date(now + ROOT_CA_VALIDITY_DAYS * MS_PER_DAY),
      },
      extensions: {
        basicConstraints: { ca: true, pathLenConstraint: 0, markAsCritical: true },
        keyUsage: { usages: [X509KeyUsage.KeyCertSign, X509KeyUsage.CrlSign], markAsCritical: true },
        subjectKeyIdentifier: { include: true },
      },
    })
    certificate.keyId = key.keyId
    const certificateBase64 = certificate.toString('base64')
    const content: StoredRootCa = { keyId: key.keyId, certificateBase64, createdAt: new Date(now).toISOString() }
    await this.agent.genericRecords.save({ content: { ...content }, tags: { recordType: ROOT_CA_RECORD_TYPE } })
    return { certificate, keyId: key.keyId, certificateBase64 }
  }

  /**
   * Fetch a signer record by id, asserting it is one of ours (purpose === 'request-signing')
   * so a stray genericRecord id can't be mutated/deleted through these endpoints.
   */
  private async requireSignerRecord(
    tenantAgent: TenantAgent,
    id: string,
  ): Promise<{ record: GenericRecord; content: StoredSigner }> {
    const record = await tenantAgent.genericRecords.findById(id)
    const content = record?.content as unknown as StoredSigner | undefined
    if (!record || content?.purpose !== 'request-signing') {
      throw new NotFoundException(`No X.509 signer found with id '${id}'`)
    }
    return { record, content }
  }

  /**
   * Delete a signer record and best-effort delete its KMS key. The record (the trust/listing
   * surface) is authoritative; a key-deletion failure must not block removal, so it is swallowed — the
   * orphaned key signs nothing once its certificate record is gone.
   */
  private async deleteRecordAndKey(tenantAgent: TenantAgent, record: GenericRecord, keyId: string): Promise<void> {
    await tenantAgent.genericRecords.deleteById(record.id)
    try {
      await tenantAgent.kms.deleteKey({ keyId })
    } catch {
      // best-effort: the key may already be gone; the certificate record removal is what matters.
    }
  }

  private async findDefaultRecord(tenantAgent: TenantAgent, clientIdPrefix: X509ClientIdPrefix) {
    const records = await tenantAgent.genericRecords.findAllByQuery({
      recordType: RECORD_TYPE,
      clientIdPrefix,
      isDefault: 'true',
    })
    return records[0] ?? null
  }

  private async clearDefault(tenantAgent: TenantAgent, clientIdPrefix: X509ClientIdPrefix): Promise<void> {
    const records = await tenantAgent.genericRecords.findAllByQuery({
      recordType: RECORD_TYPE,
      clientIdPrefix,
      isDefault: 'true',
    })
    for (const record of records) {
      record.content = { ...record.content, isDefault: false }
      record.setTag('isDefault', 'false')
      await tenantAgent.genericRecords.update(record)
    }
  }
}
