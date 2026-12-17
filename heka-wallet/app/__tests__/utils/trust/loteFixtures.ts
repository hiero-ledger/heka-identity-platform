import { createPublicKey, generateKeyPairSync, JsonWebKey, KeyObject, sign, verify } from 'crypto'

import { createLote, LoteDocument, service, TrustedEntity } from '@owf/eudi-lote'

import type { TrustVerifyAgent } from '../../../src/utils/trust/loteTrustSource'

/**
 * Signed trust lists for the trust tests, built and signed as the Heka identity service publishes them: a LoTE made
 * with `@owf/eudi-lote`, issuer entries of the TS 119 612 `EAA` type with the `granted` status, and a compact JWS with
 * the header `{ alg, x5c: [list signer leaf], iat }` and no `typ`. The certificates are stand-ins: the tests mock
 * Credo's `X509Certificate`, and each stand-in name has its own key pair here ({@link signerPublicJwk}).
 */

export const SERVICE_TYPE = {
  eaa: 'http://uri.etsi.org/TrstSvc/Svctype/EAA',
  pidIssuance: 'http://uri.etsi.org/19602/SvcType/PID/Issuance',
  pubEaaIssuance: 'http://uri.etsi.org/19602/SvcType/PubEAA/Issuance',
  wrpacIssuance: 'http://uri.etsi.org/19602/SvcType/WRPAC/Issuance',
  /** Not a type of TS 119 602: no anchor for any role. */
  eaaIssuance: 'http://uri.etsi.org/19602/SvcType/EAA/Issuance',
} as const

export const SERVICE_STATUS = {
  granted: 'http://uri.etsi.org/TrstSvc/TrustedList/Svcstatus/granted',
  notified: 'http://uri.etsi.org/19602/PidProvidersList/SvcStatus/notified',
  withdrawn: 'http://uri.etsi.org/TrstSvc/TrustedList/Svcstatus/withdrawn',
} as const

const DAY_MS = 24 * 60 * 60 * 1000

/** One listed service: the EAA type and the granted status unless given; `null` leaves the field out. */
export interface ListedService {
  certificate: string
  type?: string | null
  status?: string | null
}

export interface ListPointer {
  location: string
  signers?: string[]
}

export interface ListOptions {
  services?: ListedService[]
  pointers?: ListPointer[]
  /** Default: seven days after now, as the identity service sets it. */
  nextUpdate?: string
  sequenceNumber?: number
}

const listedService = ({ certificate, type, status }: ListedService) => {
  const builder = service().name('Issuer', 'en')
  if (type !== null) builder.type(type ?? SERVICE_TYPE.eaa)
  if (status !== null) builder.status(status ?? SERVICE_STATUS.granted)
  return builder.addCertificate(certificate).build()
}

/** A LoTE with one trusted entity per service. */
export function buildList(options: ListOptions = {}): LoteDocument {
  const now = Date.now()
  const entities: TrustedEntity[] = (options.services ?? [{ certificate: 'MIID_ANCHOR' }]).map((listed) => ({
    TrustedEntityInformation: {
      TEName: [{ lang: 'en', value: 'Tenant' }],
      TEAddress: { TEPostalAddress: [], TEElectronicAddress: [] },
    },
    TrustedEntityServices: [listedService(listed)],
  }))
  return createLote(
    {
      LoTEType: 'https://heka.id/trust/lote/type/scheme-eaa-providers',
      SchemeOperatorName: [{ lang: 'en', value: 'Heka' }],
      ...(options.sequenceNumber !== undefined ? { LoTESequenceNumber: options.sequenceNumber } : {}),
      ListIssueDateTime: new Date(now).toISOString(),
      NextUpdate: options.nextUpdate ?? new Date(now + 7 * DAY_MS).toISOString(),
      ...(options.pointers
        ? {
            PointersToOtherLoTE: options.pointers.map((pointer) => ({
              LoTELocation: pointer.location,
              ServiceDigitalIdentities: [{ X509Certificates: (pointer.signers ?? []).map((val) => ({ val })) }],
              LoTEQualifiers: [
                {
                  LoTEType: 'https://other.example/lote-type',
                  SchemeOperatorName: [{ lang: 'en', value: 'Other' }],
                  MimeType: 'application/jose',
                },
              ],
            })),
          }
        : {}),
    },
    entities
  )
}

const keyPairs = new Map<string, { privateKey: KeyObject; publicKey: KeyObject }>()

/** The key pair of a stand-in certificate: P-384 when its name ends in `P384`, otherwise P-256. */
function keyPairOf(certificate: string) {
  let keyPair = keyPairs.get(certificate)
  if (!keyPair) {
    keyPair = generateKeyPairSync('ec', { namedCurve: certificate.endsWith('P384') ? 'P-384' : 'P-256' })
    keyPairs.set(certificate, keyPair)
  }
  return keyPair
}

/** The public JWK of a stand-in certificate, which the tests' `X509Certificate` mock hands out as its key. */
export const signerPublicJwk = (certificate: string): JsonWebKey =>
  keyPairOf(certificate).publicKey.export({ format: 'jwk' })

const digestOf = (alg: string | null): string => (alg === 'ES384' ? 'sha384' : 'sha256')

const b64url = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url')

export interface SignOptions {
  /** Default `ES256`; `null` leaves `alg` out of the header. */
  alg?: string | null
  /** Default `['LEAF']`; `null` leaves `x5c` out of the header. */
  x5c?: unknown[] | null
  typ?: string
  /** The stand-in certificate whose key signs; default the first of `x5c`. */
  signer?: string
}

/**
 * A compact JWS of `payload` as JSON, or of a string `payload` as it is, signed with the stand-in key of the signer
 * (raw r‖s, as JWS has it).
 */
export function signList(payload: unknown, options: SignOptions = {}): string {
  const alg = options.alg === undefined ? 'ES256' : options.alg
  const x5c = options.x5c === undefined ? ['LEAF'] : options.x5c
  const header = {
    ...(alg !== null ? { alg } : {}),
    ...(options.typ !== undefined ? { typ: options.typ } : {}),
    ...(x5c !== null ? { x5c } : {}),
    iat: Math.floor(Date.now() / 1000),
  }
  const payloadPart = typeof payload === 'string' ? Buffer.from(payload).toString('base64url') : b64url(payload)
  const signingInput = `${b64url(header)}.${payloadPart}`
  const signer = options.signer ?? (typeof x5c?.[0] === 'string' ? x5c[0] : 'LEAF')
  const signature = sign(digestOf(alg), Uint8Array.from(Buffer.from(signingInput)), {
    key: keyPairOf(signer).privateKey,
    dsaEncoding: 'ieee-p1363',
  })
  return `${signingInput}.${signature.toString('base64url')}`
}

/** A {@link TrustVerifyAgent} whose key management verifies with Node's crypto; the chain validation is a mock. */
export function nodeCryptoAgent(
  overrides: Partial<{ validate: jest.Mock }> = {}
): TrustVerifyAgent & { kms: { verify: jest.Mock } } {
  return {
    x509: { validateCertificateChain: overrides.validate ?? jest.fn().mockResolvedValue([]) },
    kms: {
      verify: jest.fn(async ({ key, algorithm, data, signature }) => ({
        verified: verify(
          digestOf(algorithm),
          data,
          { key: createPublicKey({ key: key.publicJwk as JsonWebKey, format: 'jwk' }), dsaEncoding: 'ieee-p1363' },
          signature
        ),
      })),
    },
  }
}
