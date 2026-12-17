import type { EuTrustedEntity, EuTrustedEntityCategory } from './eu-trust-anchor-ingestion.service'
import type { EuLoteSource } from 'config/agent'

import { createHash, webcrypto, X509Certificate } from 'node:crypto'

import { verifyJades } from '@owf/eudi-jades'
import { getNotifiedTrustedEntities, LoteProfile, validateLote, validateLoteProfile } from '@owf/eudi-lote'

import { EU_LOTE_SERVICE_TYPE, EU_TL_SERVICE_TYPE } from './eu-service-types'

/**
 * Reading one **ETSI TS 119 602 List of Trusted Entities** (LoTE): the compact JAdES signature it is published as,
 * its validation, and which of its entries are issuer anchors. `@owf/eudi-jades` and `@owf/eudi-lote` parse and
 * validate; what is decided here is whose signature counts and which services become anchors.
 */

type VerifyJwsCallback = Parameters<typeof verifyJades>[0]['verifyJwsCallback']
type JwsSigner = Parameters<VerifyJwsCallback>[0]
type ProtectedHeader = Parameters<VerifyJwsCallback>[1]['protectedHeader']
type SignerJwk = Extract<Awaited<ReturnType<VerifyJwsCallback>>, { verified: true }>['signerJwk']
type SubtleCrypto = typeof webcrypto.subtle

/**
 * The JWS algorithms a list may be signed with, with their WebCrypto parameters. Signatures are verified with Node's
 * own crypto: the lists of the European Commission are signed with RSA keys, which Credo's Askar key management
 * can't verify.
 */
const SIGNATURE_ALGORITHMS: Readonly<
  Record<string, { importKey: Parameters<SubtleCrypto['importKey']>[2]; verify: Parameters<SubtleCrypto['verify']>[0] }>
> = {
  ES256: { importKey: { name: 'ECDSA', namedCurve: 'P-256' }, verify: { name: 'ECDSA', hash: 'SHA-256' } },
  ES384: { importKey: { name: 'ECDSA', namedCurve: 'P-384' }, verify: { name: 'ECDSA', hash: 'SHA-384' } },
  ES512: { importKey: { name: 'ECDSA', namedCurve: 'P-521' }, verify: { name: 'ECDSA', hash: 'SHA-512' } },
  RS256: { importKey: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, verify: { name: 'RSASSA-PKCS1-v1_5' } },
  RS384: { importKey: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-384' }, verify: { name: 'RSASSA-PKCS1-v1_5' } },
  RS512: { importKey: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-512' }, verify: { name: 'RSASSA-PKCS1-v1_5' } },
  PS256: { importKey: { name: 'RSA-PSS', hash: 'SHA-256' }, verify: { name: 'RSA-PSS', saltLength: 32 } },
  PS384: { importKey: { name: 'RSA-PSS', hash: 'SHA-384' }, verify: { name: 'RSA-PSS', saltLength: 48 } },
  PS512: { importKey: { name: 'RSA-PSS', hash: 'SHA-512' }, verify: { name: 'RSA-PSS', saltLength: 64 } },
}

/** Node's names of the digests an `x5t#o` header may name its certificate with, by `digAlg` in lower case. */
const CERTIFICATE_DIGESTS = new Map([
  ['s256', 'sha256'],
  ['s384', 'sha384'],
  ['sha-384', 'sha384'],
  ['s512', 'sha512'],
  ['sha-512', 'sha512'],
])

const certificateDigest = (certificateBase64: string, algorithm: string): string =>
  createHash(algorithm).update(Buffer.from(certificateBase64, 'base64')).digest('base64url')

/**
 * The pinned certificate a signature names as its signer: the one byte-equal to the leaf of `x5c`, or, when the header
 * has no `x5c`, the one whose digest is the header's `x5t#S256` or `x5t#o`.
 */
function findPinnedSigner(
  signer: JwsSigner,
  header: ProtectedHeader,
  pinnedSignerCertificates: readonly string[],
): string | undefined {
  if (signer.method === 'x5c') {
    const leaf = Buffer.from(signer.x5c[0] ?? '', 'base64')
    return pinnedSignerCertificates.find((certificate) => Buffer.from(certificate, 'base64').equals(leaf))
  }

  const sha256Digest: unknown = header['x5t#S256']
  if (typeof sha256Digest === 'string') {
    return pinnedSignerCertificates.find((certificate) => certificateDigest(certificate, 'sha256') === sha256Digest)
  }
  const otherDigest = header['x5t#o'] as { digAlg?: unknown; digVal?: unknown } | undefined
  const algorithm =
    typeof otherDigest?.digAlg === 'string' ? CERTIFICATE_DIGESTS.get(otherDigest.digAlg.toLowerCase()) : undefined
  if (!algorithm) return undefined
  return pinnedSignerCertificates.find(
    (certificate) => certificateDigest(certificate, algorithm) === otherDigest?.digVal,
  )
}

export interface VerifiedLote {
  /** The payload of the signature, which is not validated yet. */
  payload: unknown
  /** The pinned certificate (base64 DER) whose key verified the signature. Its validity period is not checked here. */
  signerCertificate: string
}

/**
 * Verify the signature of a list against the certificates pinned for it, and return its payload.
 *
 * The header only says which certificate signed. The key comes from the pinned copy of that certificate, so a list
 * signed by anyone else fails, whatever its header carries. No `typ` is required: the lists in use differ in it.
 *
 * @throws when the signature is malformed, uses another algorithm, names no pinned certificate, or does not verify
 */
export async function verifyLoteSignature(
  jws: string,
  pinnedSignerCertificates: readonly string[],
): Promise<VerifiedLote> {
  let signerCertificate: string | undefined

  const verifyJwsCallback: VerifyJwsCallback = async (signer, { signingInputBytes, signature, protectedHeader }) => {
    const pinned = findPinnedSigner(signer, protectedHeader, pinnedSignerCertificates)
    if (!pinned) throw new Error('The list is not signed with a certificate pinned for it')

    // The key is taken with Node's certificate parser, like the crypto that uses it. Credo's parser reads only the
    // key types of its own key management, and list signers have others (RSASSA-PSS keys, for one)
    const publicKey = new X509Certificate(Buffer.from(pinned, 'base64')).publicKey
    // `allowedAlgorithms` lets only the algorithms of the table reach the callback
    const algorithm = SIGNATURE_ALGORITHMS[signer.alg]
    const key = await webcrypto.subtle
      .importKey('spki', publicKey.export({ type: 'spki', format: 'der' }), algorithm.importKey, true, ['verify'])
      .catch((error: unknown) => {
        throw new Error(`The key of the pinned certificate can't verify a ${signer.alg} signature`, { cause: error })
      })
    if (
      !(await webcrypto.subtle.verify(algorithm.verify, key, Buffer.from(signature, 'base64url'), signingInputBytes))
    ) {
      throw new Error('The signature does not verify with the key of the pinned certificate')
    }

    signerCertificate = pinned
    return { verified: true, signerJwk: (await webcrypto.subtle.exportKey('jwk', key)) as SignerJwk }
  }

  const { payload } = await verifyJades({
    jws,
    allowedAlgorithms: Object.keys(SIGNATURE_ALGORITHMS),
    // `custom` is a header without `x5c`, which names its certificate by digest
    allowedSignerMethods: ['x5c', 'custom'],
    verifyJwsCallback,
  })
  if (!signerCertificate) throw new Error('The signature of the list was not verified')

  return { payload: JSON.parse(Buffer.from(payload).toString('utf8')) as unknown, signerCertificate }
}

// --- Validation and the services that become anchors ------------------------------------------------

interface AnchorService {
  category: EuTrustedEntityCategory
  use: 'issuance' | 'status'
  /** The type counts only in a list validated at `schema` level: the EU profiles don't have it. */
  schemaLevelOnly?: true
}

/**
 * The service types whose certificates become issuer anchors. Nothing else ever does: wallet providers, access and
 * registration certificate providers and every other type are listed for other purposes.
 */
const ANCHOR_SERVICES: ReadonlyMap<string, AnchorService> = new Map([
  [EU_LOTE_SERVICE_TYPE.pidIssuance, { category: 'pid', use: 'issuance' }],
  [EU_LOTE_SERVICE_TYPE.pidRevocation, { category: 'pid', use: 'status' }],
  [EU_LOTE_SERVICE_TYPE.pubEaaIssuance, { category: 'pubEaa', use: 'issuance' }],
  [EU_LOTE_SERVICE_TYPE.pubEaaRevocation, { category: 'pubEaa', use: 'status' }],
  [EU_TL_SERVICE_TYPE.eaa, { category: 'eaa', use: 'issuance', schemaLevelOnly: true }],
])

/** The parts of a validated list the mapping reads, which every profile and both validation modes share. */
interface ListedEntity {
  TrustedEntityServices: {
    ServiceInformation: {
      ServiceTypeIdentifier?: string
      ServiceStatus?: string
      ServiceDigitalIdentity: { X509Certificates?: { val: string }[] }
    }
  }[]
}

interface ValidationIssue {
  severity: string
  path: readonly (string | number)[]
  message: string
}

const describeIssues = (issues: readonly ValidationIssue[]): string => {
  const errors = issues.filter((issue) => issue.severity === 'error')
  const shown = errors.slice(0, 3).map((issue) => `${issue.path.join('.')}: ${issue.message}`)
  return `${shown.join('; ')}${errors.length > shown.length ? `; and ${errors.length - shown.length} more` : ''}`
}

export interface ReadLote {
  sequenceNumber: number
  nextUpdate: string
  /**
   * One entry per trusted entity and category, with the certificates as the list has them (base64 DER, not parsed).
   * An entity without an issuance certificate has none.
   */
  entities: EuTrustedEntity[]
}

/**
 * Validate the payload of a verified list at the level of its source, and read its issuer anchors.
 *
 * - `profile`: the list is an EU PID Providers List or an EU Pub-EAA Providers List of TS 119 602, in the package's
 *   `compat` mode, which accepts the deviations of the lists in use that don't change who is trusted. Only notified
 *   services count.
 * - `schema`: the list only has to be a well-formed LoTE, for lists that claim no EU profile (Heka's own) or miss it.
 *   A service counts when it has no status, or one that ends in `/granted` or `/notified`.
 *
 * @throws when the list does not validate
 */
export function readLote(payload: unknown, source: Pick<EuLoteSource, 'validation' | 'territories'>): ReadLote {
  let entities: readonly ListedEntity[]
  if (source.validation === 'schema') {
    const result = validateLote(payload, { mode: 'compat' })
    if (!result.valid) throw new Error(`The list is not a valid LoTE: ${describeIssues(result.issues)}`)
    entities = (result.lote.LoTE.TrustedEntitiesList ?? []).map((entity) => ({
      TrustedEntityServices: entity.TrustedEntityServices.filter(
        ({ ServiceInformation: { ServiceStatus: status } }) => {
          return status === undefined || status.endsWith('/granted') || status.endsWith('/notified')
        },
      ),
    }))
  } else {
    const result = validateLoteProfile(payload, [LoteProfile.EuPidProvidersList, LoteProfile.EuPubEaaProvidersList], {
      mode: 'compat',
      ...(source.territories ? { allowedTerritories: source.territories } : {}),
    })
    if (!result.valid) {
      throw new Error(
        `The list is not a valid EU PID Providers List or EU Pub-EAA Providers List: ${describeIssues(result.issues)}`,
      )
    }
    entities = getNotifiedTrustedEntities(result.lote)
  }

  const information = (
    payload as { LoTE: { ListAndSchemeInformation: { LoTESequenceNumber: number; NextUpdate: string } } }
  ).LoTE.ListAndSchemeInformation
  return {
    sequenceNumber: information.LoTESequenceNumber,
    nextUpdate: information.NextUpdate,
    entities: entities.flatMap((entity) => anchorsOfEntity(entity, source.validation)),
  }
}

function anchorsOfEntity(entity: ListedEntity, validation: EuLoteSource['validation']): EuTrustedEntity[] {
  const byCategory = new Map<EuTrustedEntityCategory, { issuance: string[]; status: string[] }>()
  for (const { ServiceInformation: information } of entity.TrustedEntityServices) {
    const anchorService = ANCHOR_SERVICES.get(information.ServiceTypeIdentifier ?? '')
    if (!anchorService || (anchorService.schemaLevelOnly && validation !== 'schema')) continue

    let certificates = byCategory.get(anchorService.category)
    if (!certificates) {
      certificates = { issuance: [], status: [] }
      byCategory.set(anchorService.category, certificates)
    }
    for (const certificate of information.ServiceDigitalIdentity.X509Certificates ?? []) {
      certificates[anchorService.use].push(certificate.val)
    }
  }

  return [...byCategory]
    .filter(([, certificates]) => certificates.issuance.length > 0)
    .map(([category, { issuance, status }]) => ({ category, issuance, ...(status.length > 0 ? { status } : {}) }))
}
