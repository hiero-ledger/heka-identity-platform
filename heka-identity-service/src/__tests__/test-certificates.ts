import type { KeyObject } from 'node:crypto'

import { constants, generateKeyPairSync, randomBytes, sign } from 'node:crypto'

import { createCertificate } from '@owf/x509'

export type TestKeyType = 'P-256' | 'P-384' | 'P-521' | 'RSA'

/** A self-signed certificate with its private key, for tests that sign with it outside an agent. */
export interface TestCertificate {
  /** Base64 DER. */
  base64: string
  privateKey: KeyObject
}

/** The JWS algorithm each key type signs its own certificate with. */
const CERTIFICATE_SIGNATURE_ALGORITHM = { 'P-256': 'ES256', 'P-384': 'ES384', 'P-521': 'ES512', RSA: 'RS256' } as const

const SIGNATURE_PARAMETERS: Record<string, { hash: string; pssSaltLength?: number }> = {
  ES256: { hash: 'sha256' },
  ES384: { hash: 'sha384' },
  ES512: { hash: 'sha512' },
  RS256: { hash: 'sha256' },
  RS384: { hash: 'sha384' },
  RS512: { hash: 'sha512' },
  PS256: { hash: 'sha256', pssSaltLength: 32 },
  PS384: { hash: 'sha384', pssSaltLength: 48 },
  PS512: { hash: 'sha512', pssSaltLength: 64 },
}

/**
 * Sign `data` as the JWS algorithm says, which is also how an XML signature and a certificate carry it: `r || s` for
 * ECDSA. The result is a copy in a buffer of its own, as the `@owf/x509` family needs it.
 */
export function signWithTestKey(privateKey: KeyObject, algorithm: string, data: Uint8Array): Uint8Array {
  const { hash, pssSaltLength } = SIGNATURE_PARAMETERS[algorithm]
  const signature = sign(hash, data, {
    key: privateKey,
    dsaEncoding: 'ieee-p1363',
    ...(pssSaltLength ? { padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: pssSaltLength } : {}),
  })
  return Uint8Array.from(signature)
}

/**
 * A self-signed certificate created with `@owf/x509` and Node's crypto. No agent is involved, so the private key is
 * at hand for signing fixtures, and RSA keys are possible, which Credo's Askar key management doesn't have.
 */
export async function createTestCertificate(
  commonName: string,
  options: { keyType?: TestKeyType; notBefore?: Date; notAfter?: Date } = {},
): Promise<TestCertificate> {
  const keyType = options.keyType ?? 'P-256'
  const { publicKey, privateKey } =
    keyType === 'RSA'
      ? generateKeyPairSync('rsa', { modulusLength: 2048 })
      : generateKeyPairSync('ec', { namedCurve: keyType })
  const signatureAlgorithm = CERTIFICATE_SIGNATURE_ALGORITHM[keyType]
  // A serial number is a positive integer: the top bit is cleared and the first octet is not zero
  const serialNumber = randomBytes(16)
  serialNumber[0] = serialNumber[0] & 0x7f || 0x01

  const { der } = await createCertificate({
    subject: [['commonName', commonName]],
    subjectPublicKey: publicKey.export({ format: 'jwk' }),
    serialNumber: serialNumber.toString('hex'),
    notBefore: options.notBefore ?? new Date(Date.now() - 24 * 60 * 60 * 1000),
    notAfter: options.notAfter ?? new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
    signatureAlgorithm,
    signer: (tbsCertificate) => signWithTestKey(privateKey, signatureAlgorithm, tbsCertificate),
  })
  return { base64: Buffer.from(der).toString('base64'), privateKey }
}

/**
 * A real certificate whose key is an RSASSA-PSS key, which Credo's certificate parser refuses: the signer of the
 * German national trusted list (`CN=German Trusted List Signer 15, O=Federal Network Agency, C=DE`), as the EU List
 * of Trusted Lists publishes it. It is valid from 2025-06-26 to 2027-07-31, and there is no private key to it.
 */
export const RSA_PSS_KEY_CERTIFICATE =
  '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'
