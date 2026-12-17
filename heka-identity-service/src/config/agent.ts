import type { AskarModuleConfigStoreOptions } from '@credo-ts/askar'
import type { InitConfig } from '@credo-ts/core'

import { X509Certificate } from 'node:crypto'
import { resolve } from 'path'

import { DidCommModuleConfigOptions } from '@credo-ts/didcomm'
import { IndyVdrPoolConfig } from '@credo-ts/indy-vdr'
import { OpenId4VciCredentialFormatProfile } from '@credo-ts/openid4vc'
import { HederaNetwork } from '@hiero-did-sdk/client'
import { registerAs } from '@nestjs/config'
import { parseSemanticIdentifier } from '@owf/eudi-access-certificate'
import { SigningKey } from 'ethers'
import express from 'express'

import { AriesCredentialFormat, ProtocolType } from 'common/types'
import {
  normalizeBase64Certificate,
  parseConfiguredAnchors,
  parseSignerCertificates,
} from 'mdoc-issuer-ca/certificate-list'
import { isProfileName, PROFILE_NAMES } from 'mdoc-issuer-ca/certificate-profiles'

import { CredentialsConfiguration } from './credential-configuration'
import { FileSystemConfig } from './file-storage'
import { INSECURE_DEFAULTS, normalizeHexPrivateKey, parseDidMethods, walletKeyFromLabel } from './insecure-defaults'

/** A discovery pointer to an external trust list, served verbatim in the `/trust-list` index. */
export interface TrustListPointer {
  location: string
  signerCertificates: string[]
  loteType?: string
  schemeOperatorName?: string
}

function parseTrustListPointers(raw: string): TrustListPointer[] {
  if (!raw.trim()) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('TRUST_LIST_POINTERS must be a JSON array')
  }
  if (!Array.isArray(parsed)) throw new Error('TRUST_LIST_POINTERS must be a JSON array')
  return parsed.map((entry, index) => {
    const pointer = entry as Partial<TrustListPointer>
    const validLocation = typeof pointer.location === 'string' && /^https?:\/\//.test(pointer.location)
    const validSigners =
      Array.isArray(pointer.signerCertificates) &&
      pointer.signerCertificates.length > 0 &&
      pointer.signerCertificates.every((certificate) => typeof certificate === 'string' && certificate.trim() !== '')
    if (!validLocation || !validSigners) {
      throw new Error(
        `TRUST_LIST_POINTERS[${index}] must have an http(s) location and a non-empty signerCertificates array`,
      )
    }
    return {
      location: pointer.location as string,
      signerCertificates: (pointer.signerCertificates as string[]).map((certificate) => certificate.trim()),
      ...(typeof pointer.loteType === 'string' ? { loteType: pointer.loteType } : {}),
      ...(typeof pointer.schemeOperatorName === 'string' ? { schemeOperatorName: pointer.schemeOperatorName } : {}),
    }
  })
}

/** One ETSI TS 119 602 list the verifier reads issuer anchors from. */
export interface EuLoteSource {
  url: string
  /** The certificates the list's signature is pinned to, as base64 DER. They count for this list only. */
  signerCertificates: string[]
  /**
   * `profile`: the list has to be an EU PID Providers List or an EU Pub-EAA Providers List. `schema`: it only has to
   * be a well-formed list, for one that claims no EU profile (Heka's own) or misses it (the German PID list).
   */
  validation: 'profile' | 'schema'
  /** The `SchemeTerritory` values a `profile` list may declare. Unset, the profiles ask for `EU`. */
  territories?: string[]
}

const EU_LOTE_SOURCE_KEYS = ['url', 'signerCertificates', 'validation', 'territories']

/** The longest delay of a Node.js timer, 2^31 - 1 ms, in whole seconds. */
const MAX_TIMER_SECONDS = 2_147_483

/**
 * A list signer certificate of the configuration (a PEM block or base64 DER) as base64 DER. A value that isn't a
 * certificate fails here, at startup: it could never verify a list. Node's parser reads it, not Credo's, which
 * refuses a certificate whose key the agents can't use, and a list signer may have such a key (RSASSA-PSS).
 */
function parseListSignerCertificate(value: string, name: string): string {
  try {
    return new X509Certificate(Buffer.from(normalizeBase64Certificate(value), 'base64')).raw.toString('base64')
  } catch {
    throw new Error(`${name} holds a value that is not an X.509 certificate (PEM or base64 DER)`)
  }
}

/**
 * The partner issuer anchors as base64 DER. They are issuer anchors of the agents, so Credo's parser reads them, and
 * they are read here whichever sources are on: the scheme list publishes them too.
 */
function parsePartnerCertificates(raw: string): string[] {
  try {
    return parseConfiguredAnchors(raw).map((certificate) => certificate.toString('base64'))
  } catch {
    throw new Error(
      'TRUST_LIST_PARTNER_CERTIFICATES holds a value that is not an X.509 certificate (PEM or base64 DER)',
    )
  }
}

function parseEuLoteSources(raw: string): EuLoteSource[] {
  if (!raw.trim()) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('EU_LOTE_SOURCES must be a JSON array')
  }
  if (!Array.isArray(parsed)) throw new Error('EU_LOTE_SOURCES must be a JSON array')

  const sources = parsed.map((entry: unknown, index): EuLoteSource => {
    const name = `EU_LOTE_SOURCES[${index}]`
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new Error(`${name} must be an object`)
    }
    const unknownKeys = Object.keys(entry).filter((key) => !EU_LOTE_SOURCE_KEYS.includes(key))
    if (unknownKeys.length > 0) {
      throw new Error(
        `${name} has unknown properties: ${unknownKeys.join(', ')} (allowed: ${EU_LOTE_SOURCE_KEYS.join(', ')})`,
      )
    }
    const { url, signerCertificates, validation = 'profile', territories } = entry as Record<string, unknown>

    if (typeof url !== 'string' || !isHttpUrl(url)) throw new Error(`${name}.url must be an http(s) URL`)
    if (
      !Array.isArray(signerCertificates) ||
      signerCertificates.length === 0 ||
      !signerCertificates.every((certificate) => typeof certificate === 'string' && certificate.trim() !== '')
    ) {
      throw new Error(`${name}.signerCertificates must be a non-empty array of certificates (PEM or base64 DER)`)
    }
    if (validation !== 'profile' && validation !== 'schema') {
      throw new Error(`${name}.validation must be "profile" or "schema"`)
    }
    if (territories !== undefined) {
      if (
        !Array.isArray(territories) ||
        territories.length === 0 ||
        !territories.every((territory) => typeof territory === 'string' && /^[A-Z]{2}$/.test(territory))
      ) {
        throw new Error(`${name}.territories must be a non-empty array of two-letter codes in upper case`)
      }
      // A schema-only list is not checked against a territory, so the value would promise a check that isn't made
      if (validation === 'schema') throw new Error(`${name}.territories applies to "profile" validation only`)
    }

    return {
      url,
      signerCertificates: (signerCertificates as string[]).map((certificate) =>
        parseListSignerCertificate(certificate, `${name}.signerCertificates`),
      ),
      validation,
      ...(territories ? { territories: territories as string[] } : {}),
    }
  })

  // The accepted copy of a list is kept by its location
  const duplicate = sources.find((source, index) => sources.findIndex(({ url }) => url === source.url) !== index)
  if (duplicate) throw new Error(`EU_LOTE_SOURCES names ${duplicate.url} more than once`)
  return sources
}

/** Split a comma-separated environment value into trimmed, non-empty entries. */
function splitCommaList(raw: string): string[] {
  return raw
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
}

/**
 * The operator's organisation as X.509 request-signing certificates name it (ETSI TS 119 411-8 access
 * certificates), with its certification practice statement and contact, in the shape `createAccessCertificate` takes.
 */
export interface AccessCertificateIdentity {
  subject: { commonName: string; organizationName: string; organizationIdentifier: string; countryName: string }
  cpsUri: string
  contact: { uris: string[]; emails: string[]; phoneNumbers: string[] }
}

const isHttpUrl = (value: string): boolean => URL.canParse(value) && /^https?:$/.test(new URL(value).protocol)

/**
 * Every value is checked here, so that a bad one fails at startup and not when a tenant provisions a signer.
 * Unset values fall back to placeholders, which `assertSecureConfiguration` refuses in production.
 */
function parseAccessCertificateIdentity(env: NodeJS.ProcessEnv): AccessCertificateIdentity {
  const organizationName =
    env.ACCESS_CERTIFICATE_ORGANIZATION_NAME || INSECURE_DEFAULTS.ACCESS_CERTIFICATE_ORGANIZATION_NAME
  const organizationIdentifier =
    env.ACCESS_CERTIFICATE_ORGANIZATION_IDENTIFIER || INSECURE_DEFAULTS.ACCESS_CERTIFICATE_ORGANIZATION_IDENTIFIER
  const countryName = env.ACCESS_CERTIFICATE_COUNTRY || INSECURE_DEFAULTS.ACCESS_CERTIFICATE_COUNTRY
  const cpsUri = env.ACCESS_CERTIFICATE_CPS_URI || INSECURE_DEFAULTS.ACCESS_CERTIFICATE_CPS_URI
  const contactEmail = env.ACCESS_CERTIFICATE_CONTACT_EMAIL || undefined
  const contactPhone = env.ACCESS_CERTIFICATE_CONTACT_PHONE || undefined
  // The profile asks for one contact of any kind, so the placeholder stands in only when none is set
  const contactUri =
    env.ACCESS_CERTIFICATE_CONTACT_URI ||
    (contactEmail || contactPhone ? undefined : INSECURE_DEFAULTS.ACCESS_CERTIFICATE_CONTACT_URI)

  const problems: string[] = []
  const identifier = parseSemanticIdentifier(organizationIdentifier)
  if (!identifier || identifier.countryCode === 'GR') {
    problems.push(
      'ACCESS_CERTIFICATE_ORGANIZATION_IDENTIFIER must be a semantic identifier of ETSI EN 319 412-1 clause 5.1.4, ' +
        'such as VATDE-123456789, NTRDE-HRB12345 or LEIXG-529900T8BM49AURSDO55 (Greece is written EL)',
    )
  }
  if (!/^[A-Z]{2}$/.test(countryName)) {
    problems.push('ACCESS_CERTIFICATE_COUNTRY must be an ISO 3166-1 alpha-2 country code in upper case')
  }
  if (!isHttpUrl(cpsUri)) problems.push('ACCESS_CERTIFICATE_CPS_URI must be an http(s) URL')
  if (contactUri && !isHttpUrl(contactUri)) problems.push('ACCESS_CERTIFICATE_CONTACT_URI must be an http(s) URL')
  if (contactEmail && !/^[^\s@]+@[^\s@]+$/.test(contactEmail)) {
    problems.push('ACCESS_CERTIFICATE_CONTACT_EMAIL must be an e-mail address')
  }
  if (contactPhone && !/^\+[0-9]{4,15}$/.test(contactPhone)) {
    problems.push('ACCESS_CERTIFICATE_CONTACT_PHONE must be an international number in digits, such as +4930000000')
  }
  if (problems.length > 0) {
    throw new Error(`The access certificate configuration is invalid:\n - ${problems.join('\n - ')}`)
  }

  return {
    subject: {
      commonName: env.ACCESS_CERTIFICATE_COMMON_NAME || organizationName,
      organizationName,
      organizationIdentifier,
      countryName,
    },
    cpsUri,
    contact: {
      uris: contactUri ? [contactUri] : [],
      emails: contactEmail ? [contactEmail] : [],
      phoneNumbers: contactPhone ? [contactPhone] : [],
    },
  }
}

export default registerAs('agent', () => {
  const label = process.env.AGENT_LABEL ?? 'Heka'

  const httpPort = process.env.AGENT_HTTP_PORT ? parseInt(process.env.AGENT_HTTP_PORT, 10) : 3001
  const wsPort = process.env.AGENT_WS_PORT ? parseInt(process.env.AGENT_WS_PORT, 10) : 3002
  const oid4VcPort = process.env.AGENT_OID4VC_PORT ? parseInt(process.env.AGENT_OID4VC_PORT, 10) : 3003

  const autoAcceptMediationRequests = process.env.AGENT_AUTO_ACCEPT_MEDIATION_REQUESTS
    ? process.env.AGENT_AUTO_ACCEPT_MEDIATION_REQUESTS.toLowerCase() !== 'false'
    : true

  // const networks: INetworkConfig[] = process.env.AGENT_NETWORKS
  //   ? (JSON.parse(process.env.AGENT_NETWORKS) as INetworkConfig[])
  //   : [
  //       {
  //         cosmosPayerSeed: 'soft antenna atom walk coin stage agree primary toward swarm brisk simple',
  //         network: 'testnet',
  //       },
  //     ]
  const bcovrin = `{"reqSignature":{},"txn":{"data":{"data":{"alias":"Node1","blskey":"4N8aUNHSgjQVgkpm8nhNEfDf6txHznoYREg9kirmJrkivgL4oSEimFF6nsQ6M41QvhM2Z33nves5vfSn9n1UwNFJBYtWVnHYMATn76vLuL3zU88KyeAYcHfsih3He6UHcXDxcaecHVz6jhCYz1P2UZn2bDVruL5wXpehgBfBaLKm3Ba","blskey_pop":"RahHYiCvoNCtPTrVtP7nMC5eTYrsUA8WjXbdhNc8debh1agE9bGiJxWBXYNFbnJXoXhWFMvyqhqhRoq737YQemH5ik9oL7R4NTTCz2LEZhkgLJzB3QRQqJyBNyv7acbdHrAT8nQ9UkLbaVL9NBpnWXBTw4LEMePaSHEw66RzPNdAX1","client_ip":"138.197.138.255","client_port":9702,"node_ip":"138.197.138.255","node_port":9701,"services":["VALIDATOR"]},"dest":"Gw6pDLhcBcoQesN72qfotTgFa7cbuqZpkX3Xo6pLhPhv"},"metadata":{"from":"Th7MpTaRZVRYnPiabds81Y"},"type":"0"},"txnMetadata":{"seqNo":1,"txnId":"fea82e10e894419fe2bea7d96296a6d46f50f93f9eeda954ec461b2ed2950b62"},"ver":"1"}
{"reqSignature":{},"txn":{"data":{"data":{"alias":"Node2","blskey":"37rAPpXVoxzKhz7d9gkUe52XuXryuLXoM6P6LbWDB7LSbG62Lsb33sfG7zqS8TK1MXwuCHj1FKNzVpsnafmqLG1vXN88rt38mNFs9TENzm4QHdBzsvCuoBnPH7rpYYDo9DZNJePaDvRvqJKByCabubJz3XXKbEeshzpz4Ma5QYpJqjk","blskey_pop":"Qr658mWZ2YC8JXGXwMDQTzuZCWF7NK9EwxphGmcBvCh6ybUuLxbG65nsX4JvD4SPNtkJ2w9ug1yLTj6fgmuDg41TgECXjLCij3RMsV8CwewBVgVN67wsA45DFWvqvLtu4rjNnE9JbdFTc1Z4WCPA3Xan44K1HoHAq9EVeaRYs8zoF5","client_ip":"138.197.138.255","client_port":9704,"node_ip":"138.197.138.255","node_port":9703,"services":["VALIDATOR"]},"dest":"8ECVSk179mjsjKRLWiQtssMLgp6EPhWXtaYyStWPSGAb"},"metadata":{"from":"EbP4aYNeTHL6q385GuVpRV"},"type":"0"},"txnMetadata":{"seqNo":2,"txnId":"1ac8aece2a18ced660fef8694b61aac3af08ba875ce3026a160acbc3a3af35fc"},"ver":"1"}
{"reqSignature":{},"txn":{"data":{"data":{"alias":"Node3","blskey":"3WFpdbg7C5cnLYZwFZevJqhubkFALBfCBBok15GdrKMUhUjGsk3jV6QKj6MZgEubF7oqCafxNdkm7eswgA4sdKTRc82tLGzZBd6vNqU8dupzup6uYUf32KTHTPQbuUM8Yk4QFXjEf2Usu2TJcNkdgpyeUSX42u5LqdDDpNSWUK5deC5","blskey_pop":"QwDeb2CkNSx6r8QC8vGQK3GRv7Yndn84TGNijX8YXHPiagXajyfTjoR87rXUu4G4QLk2cF8NNyqWiYMus1623dELWwx57rLCFqGh7N4ZRbGDRP4fnVcaKg1BcUxQ866Ven4gw8y4N56S5HzxXNBZtLYmhGHvDtk6PFkFwCvxYrNYjh","client_ip":"138.197.138.255","client_port":9706,"node_ip":"138.197.138.255","node_port":9705,"services":["VALIDATOR"]},"dest":"DKVxG2fXXTU8yT5N7hGEbXB3dfdAnYv1JczDUHpmDxya"},"metadata":{"from":"4cU41vWW82ArfxJxHkzXPG"},"type":"0"},"txnMetadata":{"seqNo":3,"txnId":"7e9f355dffa78ed24668f0e0e369fd8c224076571c51e2ea8be5f26479edebe4"},"ver":"1"}
{"reqSignature":{},"txn":{"data":{"data":{"alias":"Node4","blskey":"2zN3bHM1m4rLz54MJHYSwvqzPchYp8jkHswveCLAEJVcX6Mm1wHQD1SkPYMzUDTZvWvhuE6VNAkK3KxVeEmsanSmvjVkReDeBEMxeDaayjcZjFGPydyey1qxBHmTvAnBKoPydvuTAqx5f7YNNRAdeLmUi99gERUU7TD8KfAa6MpQ9bw","blskey_pop":"RPLagxaR5xdimFzwmzYnz4ZhWtYQEj8iR5ZU53T2gitPCyCHQneUn2Huc4oeLd2B2HzkGnjAff4hWTJT6C7qHYB1Mv2wU5iHHGFWkhnTX9WsEAbunJCV2qcaXScKj4tTfvdDKfLiVuU2av6hbsMztirRze7LvYBkRHV3tGwyCptsrP","client_ip":"138.197.138.255","client_port":9708,"node_ip":"138.197.138.255","node_port":9707,"services":["VALIDATOR"]},"dest":"4PS3EDQ3dW1tci1Bp6543CfuuebjFrg36kLAUcskGfaA"},"metadata":{"from":"TWwCRQRZ2ZHMJFn9TzLp7W"},"type":"0"},"txnMetadata":{"seqNo":4,"txnId":"aa5e817d7cc626170eca175822029339a444eb0ee8f0bd20d3b0b76e566fb008"},"ver":"1"}
{"reqSignature":{"type":"ED25519","values":[{"from":"QacK4UiSTf1aaK48TxuEGR","value":"4DmDvSN6GactxZBNs1TmoLvFST4aKUir83DxBnwvM9aoZS8NkouhmZjck2yNGgNUYkNkLQdf2NFthCC3shLiEk7b"}]},"txn":{"data":{"data":{"alias":"BCovrin01","blskey":"4B2YFAa8MDiGuh7CvjD5nuApqXMGvgYbdbZq3D8pQywTaLZmuMKcNu9KHZM7E64ZypBfKfgfPzADdQaLhhh5NA1ycuoG84pQz1Q1RjaRNf9HP5YH9NFjSnS1ssVNjLyX2courwdVfYbNZ2MTNY8nAuiD3g1Jn3MJcvchAK1xGeeqkuy","blskey_pop":"QrCvZzZJoGMsDM16XMryE2p2vvfr3ah3ZXj2PQe5DBKpdcnc6Lcb6m8TTRtJLvFbFWhcbUXVZVeESEWFu4hmawimcrytUUvwukP2m1chAL35rF7Yw9htnNVf6yRPcuJvyFucYKLvESSueCzt1gb7E6dersqij18yqoeHEismXZct3h","client_ip":"130.107.207.129","client_port":9702,"node_ip":"130.107.207.129","node_port":9701,"services":["VALIDATOR"]},"dest":"HKG8kcARyViNsZhXZiUpPZKXfQEWAyd34LusbqGTBmNe"},"metadata":{"digest":"d632c4f256783cfa41373036494d6d5a8da186143a3ecfbdbbfdf0f23fe91a05","from":"QacK4UiSTf1aaK48TxuEGR","payloadDigest":"d4f4f9fef10d3b71b5d231a9d1443bda4d575fe349daccbdbbdb0819bbc457a9","reqId":1757965190326432796},"protocolVersion":2,"type":"0"},"txnMetadata":{"seqNo":5,"txnTime":1757965188},"ver":"1"}
{"reqSignature":{"type":"ED25519","values":[{"from":"QacK4UiSTf1aaK48TxuEGR","value":"3ZStF5Rjh9JyYnSCD6BZftMtY2Cp8xnptj2fJfXUAh9xARm7tGVy7nbDvsgaYSkZ3Xi6eNMuJwLptVqCv5pdpA2N"}]},"txn":{"data":{"data":{"alias":"BCovrin01","services":[]},"dest":"HKG8kcARyViNsZhXZiUpPZKXfQEWAyd34LusbqGTBmNe"},"metadata":{"digest":"a63fde55671b0b38a39109cedf5f4a20f33e62840bdc895947c0bb254ec9724f","from":"QacK4UiSTf1aaK48TxuEGR","payloadDigest":"6912fdf0278d1e81e7f1eb51c7c1f22876846638172a960c28b3a70eb0131cb0","reqId":1757965418732675268},"protocolVersion":2,"type":"0"},"txnMetadata":{"seqNo":6,"txnTime":1757965417},"ver":"1"}
{"reqSignature":{"type":"ED25519","values":[{"from":"QacK4UiSTf1aaK48TxuEGR","value":"66f2YgxoCTcGhCxejwpXbjxLf4HDa4uKDp2uETLADzmW1Zy6P8X6rnmJm3bSDCwkuDQ1MBsabhK3SJoEE2C2UQJC"}]},"txn":{"data":{"data":{"alias":"BCovrin01","services":["VALIDATOR"]},"dest":"HKG8kcARyViNsZhXZiUpPZKXfQEWAyd34LusbqGTBmNe"},"metadata":{"digest":"87078cbf94319c6bfeadcf5658533508622835a9169a2ed0578e820e93083f5d","from":"QacK4UiSTf1aaK48TxuEGR","payloadDigest":"d51b5f912ad397560669973e31b80ed1950fbc37343b962a6f64e51997228021","reqId":1757966728426907714},"protocolVersion":2,"type":"0"},"txnMetadata":{"seqNo":7,"txnTime":1757966727},"ver":"1"}
{"reqSignature":{"type":"ED25519","values":[{"from":"GP6VVbdWPjKcL8ahbbxS21","value":"3iBuKUYwMXgLywU1o2aWUcqTzJupLMfe91Y3gEnkWA9WtUxsXBfX2MtPqPuF7cRxGnCEtWQAXAwESvZeJjYxZbib"}]},"txn":{"data":{"data":{"alias":"BCovrin02","blskey":"2Lwv1yGbK9pfouhSgMBU5gM4pkKckRpm2banfsm2Erk8tAXR2HJYmYmysm7sKWPQw7nF3qzFxMuvx3B2uWFyxqk23Qhdc9iZKKKmE4CxND9GqzBoDNVz8yC6CyiTTkqvC2cGvGcf7fWRBicZoMzLwfsUuYYuo9sUnG2eh6JfUpRS597","blskey_pop":"RRYeUCfFAcgzBZoCdkjq77VGaJdS2uuKite92mE4RKxspkJbvNpGUoQt8Yk6SVN6LK8pEnTZggPByYUzwKv3uE9etbzAYBKuQ5MadAL3wTdUfpZisHqUqpuPoroR1YsTNPwNFyzdenL3WwAqcs95ZHuNf8XuFyaxdWiNLhHzcsYvwy","client_ip":"130.107.207.129","client_port":9704,"node_ip":"130.107.207.129","node_port":9703,"services":["VALIDATOR"]},"dest":"E3gWL16C74AGtdNABGNtPrS8xAfgNVdZHeD1B9gQNojQ"},"metadata":{"digest":"b6e53f5fda5804b23b0e58b592ea031d5f490d54cf89a92d159af1de9f61bb56","from":"GP6VVbdWPjKcL8ahbbxS21","payloadDigest":"9a75b39db6b1b06f520d931ed02521e26a5350bb834780dcd5a1b61ba1f644e0","reqId":1758027129447701708},"protocolVersion":2,"type":"0"},"txnMetadata":{"seqNo":8,"txnTime":1758027129},"ver":"1"}
{"reqSignature":{"type":"ED25519","values":[{"from":"B3d91BzBvxeJY29S53kvZS","value":"3Vd7GHXrr7B1Nox4AGLVUWk9eJUUzzcfk6sh8AimNJ8PQEGbbNyoZ8ieK8hVJworutg15PALLgxmUz7oyhpQ5P7Y"}]},"txn":{"data":{"data":{"alias":"BCovrin03","blskey":"15q94XEnswiaCbJWLNFfw1sX4LNeivqRK4z4wHDnEVscCjYs1aJFPZyWmsU7DzNo31ZzqHrxGkYvZBiMAWR5WEB98ipQodVWrYy7GNibhCTs9F18HhYNzKgQWYcvXknYCL7e6KzrNU4qbodNCdy3k1pmWdSQHetsiR6ZbqnVZdrJKFt","blskey_pop":"QySdiYeES9Qy3BacCS5kFqGF2Gfc25mXni7a4rnrfXFmLFh73BKVhaLPL4Nr4cuCkMPYkN6HziTGS15fs9hzE4s4YZYuiHp83GnSWdmxnBiFGEUSUUwJDUXMhHUwxcNsCuTmrBbJoxcv2D8eecqoqD4QCRiiBGtbVpFVeJzBtm787R","client_ip":"130.107.207.129","client_port":9706,"node_ip":"130.107.207.129","node_port":9705,"services":["VALIDATOR"]},"dest":"3bH3KWZ2q8TFQ8Bdyj9skAvWet99CDWjYVqJS4yUbBxn"},"metadata":{"digest":"1a4e33e56fb93498cd6d3d63c8302b419990bd624c79b7f3bcd1c4b477bd4222","from":"B3d91BzBvxeJY29S53kvZS","payloadDigest":"ec58f2474e1f2cab5037e043df2c0200868476e058ef46813264b6fc2464c304","reqId":1758028609248616672},"protocolVersion":2,"type":"0"},"txnMetadata":{"seqNo":9,"txnTime":1758028609},"ver":"1"}
{"reqSignature":{"type":"ED25519","values":[{"from":"LukV4612A9ro4JhTM6o4GJ","value":"5VHd6H2wbrVjcWUrSnvnZU25BZAP2T65dkemDkcQis9iz2yS2ez7mwQGcLook1UarAHp6mcmYgwZw58ixArhonxq"}]},"txn":{"data":{"data":{"alias":"BCovrin04","blskey":"2GQf9xmHsraSZqgDi44dgit98Jf2yzKY9Ky5McPUswUVwjnUyssfUbUxJJrhbYNNEeAcaThL3tRpGFWbCjQwRDSyBQ6BNRG7D7Xvvq3HhvNbeY4uFGURq5u1mua3vFEugMJVpRLTuFCaaFq7a1TEFS6BenBzV6SnqUcMsRZBrXUnyHh","blskey_pop":"R33FtSQnjQK5KsZqDbmJ9VcqzwYyJYtv68hQ1q5JEsy8G1LV1Y4VCeUjbVqHvQyqrZ4gzyVNLMZq1pxksN7hfSJ6vRJoFK9KKk4Tq1w4ChXEkTrDo7NbnZBvxz1cPDk2xPsj6tMvse7wNNADWTkc3isB4TyGmQx4gsfM7BaYMvmv87","client_ip":"130.107.207.129","client_port":9708,"node_ip":"130.107.207.129","node_port":9707,"services":["VALIDATOR"]},"dest":"7zGQEHtRvdTEBMftor2EEMqUjsyq4TTq35EwkZvwFQ7G"},"metadata":{"digest":"56481aaaadef7e18e7dbdcf946cecff8c5ffe4a36c73eda053f687c484ddc039","from":"LukV4612A9ro4JhTM6o4GJ","payloadDigest":"c991ff00d185f0e969e4f05e5180313c2f9ca5fca429b91731a4308d0ed12c7f","reqId":1758029835980946655},"protocolVersion":2,"type":"0"},"txnMetadata":{"seqNo":10,"txnTime":1758029836},"ver":"1"}
{"reqSignature":{"type":"ED25519","values":[{"from":"6WdiPynfLWAp67M9TtX5hR","value":"2QKLsxyZfqiFJ4uxZhErbem9DK44CKhQyBaytYztvzsT38vAxdJyFXDJq3bytLEPee4mUsqKpn4ivBMvAxeHEGec"},{"from":"MjjBAYk1ef7PGdXAx7zR5J","value":"2RwBGhhvZZ6NjXfAMPCtBYv5UNrHHEPDjJAZEqHhRYCky5BJZ1GyYAEJU7dndYu5ZmiFkf82TTF2VdMRPhVgEqKy"}]},"txn":{"data":{"data":{"alias":"Node1","services":[]},"dest":"Gw6pDLhcBcoQesN72qfotTgFa7cbuqZpkX3Xo6pLhPhv"},"metadata":{"digest":"05d3d61f30e39720db180ecfe0c71b484624c922e4dad0fd675738590299a416","from":"6WdiPynfLWAp67M9TtX5hR","payloadDigest":"fd08771e613205b29cceb98ba6f747d71f290bfc3a9f40b53b40a9343e674697","reqId":1758282360126895134},"protocolVersion":2,"type":"0"},"txnMetadata":{"seqNo":11,"txnTime":1758282814},"ver":"1"}
{"reqSignature":{"type":"ED25519","values":[{"from":"6WdiPynfLWAp67M9TtX5hR","value":"3UMbEeaekPaEGmaKvLDY6mJEry9tPditDnLpEcnCr2unvW18oEBDfvtQnMpyQvRVnEu7AWrecrmmXDF5V7x45tvm"},{"from":"MjjBAYk1ef7PGdXAx7zR5J","value":"3EzfxhdaZRg7JPQ9ZU7hoEpkxqz3eQdhMi6M8G3yXWsWzBMbtitoLsfvJovSrF3mNWBwLaeycqr1hr9f93HBbhNz"}]},"txn":{"data":{"data":{"alias":"Node2","services":[]},"dest":"8ECVSk179mjsjKRLWiQtssMLgp6EPhWXtaYyStWPSGAb"},"metadata":{"digest":"51e493edb3780f39685b69997d32398c1d369a78c9d90061e7cfaa623f971ab6","from":"6WdiPynfLWAp67M9TtX5hR","payloadDigest":"6410198918b9fa3470d8f9087dd33491c581b9173d7559b82d88eeef3881522c","reqId":1758282381408073735},"protocolVersion":2,"type":"0"},"txnMetadata":{"seqNo":12,"txnTime":1758285422},"ver":"1"}
{"reqSignature":{"type":"ED25519","values":[{"from":"6WdiPynfLWAp67M9TtX5hR","value":"65yM7JJPfApoRAh7J3TymkihVHFi3AxJCbD8XRkJ9gerFqtSsHdcCNpJE5e6n2k4UaZefP4aqx6k29VsZAs8EoRj"},{"from":"MjjBAYk1ef7PGdXAx7zR5J","value":"4wfubtzyyn3y1pbNa4XtmRxm8SNN4oRmLWvsU85wzvT84Fy6Hcoqp7zDuEqq7h3Pa9uJkuT4Agtsxsk3ZpRWSHdp"}]},"txn":{"data":{"data":{"alias":"Node3","services":[]},"dest":"DKVxG2fXXTU8yT5N7hGEbXB3dfdAnYv1JczDUHpmDxya"},"metadata":{"digest":"e5f6242087aa0fb6cb252b1b649f327e041a8649cc4eddb6286b29abcbf7c64b","from":"6WdiPynfLWAp67M9TtX5hR","payloadDigest":"4ff076fcd21144775995d92b7e609338ff78eb7f05b8de341aec3d850845a1d9","reqId":1758282408190098518},"protocolVersion":2,"type":"0"},"txnMetadata":{"seqNo":13,"txnTime":1758285888},"ver":"1"}
{"reqSignature":{"type":"ED25519","values":[{"from":"6WdiPynfLWAp67M9TtX5hR","value":"4BNUD13NrDx2ADAV13kyePTvbC1iJq5YWwAPDg42m1JSGQkJgacAHtdunD22sJKiiRuijhnL5HaYXD5qKgLZ2pfE"},{"from":"MjjBAYk1ef7PGdXAx7zR5J","value":"4hLK4N4esjaMRRgViAfjQ5FWijM5hkLdurmFh6qPTrTvHQhkgjAQw8qzkYHD5QshRKgXtLut3icJtXQ9C7PNrmEk"}]},"txn":{"data":{"data":{"alias":"Node4","services":[]},"dest":"4PS3EDQ3dW1tci1Bp6543CfuuebjFrg36kLAUcskGfaA"},"metadata":{"digest":"9c8e078bab9179d53d236906f9bc500c89dfaba9db628ddebc688e7d8a6b3914","from":"6WdiPynfLWAp67M9TtX5hR","payloadDigest":"c39040f5ca85d04d21419ac895c0eafaa0168095302ecd780d35da46bf9af92b","reqId":1758282424273905271},"protocolVersion":2,"type":"0"},"txnMetadata":{"seqNo":14,"txnTime":1758286183},"ver":"1"}`

  const networks: [IndyVdrPoolConfig, ...IndyVdrPoolConfig[]] = [
    {
      genesisTransactions: bcovrin,
      indyNamespace: 'bcovrin:test',
      isProduction: false,
      connectOnStartup: true,
    },
  ]

  const walletPostgresHost = process.env.WALLET_POSTGRES_HOST ?? 'localhost'
  const walletPostgresPort = process.env.WALLET_POSTGRES_PORT ? parseInt(process.env.WALLET_POSTGRES_PORT, 10) : 5432
  const walletPostgresUser = process.env.WALLET_POSTGRES_USER ?? 'heka'
  const walletPostgresPass = process.env.WALLET_POSTGRES_PASSWORD ?? INSECURE_DEFAULTS.WALLET_POSTGRES_PASSWORD
  // Unset, the key is derived from the label, which keeps stores created without it opening
  const walletKey = process.env.AGENT_WALLET_KEY || walletKeyFromLabel(label)

  // Public endpoints advertised to wallets and DIDComm peers. For anything
  // beyond a same-host setup, set the AGENT_*_ENDPOINT variables in .env
  // (e.g. to an ngrok URL).
  const host = process.env.EXPRESS_HOST || 'localhost'
  const httpEndpoint = process.env.AGENT_HTTP_ENDPOINT ?? `http://${host}:${httpPort}`
  const wsEndpoint = process.env.AGENT_WS_ENDPOINT ?? `ws://${host}:${wsPort}`
  const oid4VciEndpoint = process.env.AGENT_OID4VCI_ENDPOINT ?? `http://${host}:${oid4VcPort}`

  // FIXME: Add `indybesu` DID method once we get public network deployed
  const didMethods = parseDidMethods(process.env)

  // For the mdoc, trust list and verifier trust variables an empty value counts as unset: the compose files pass each
  // of them through, empty when nobody sets it
  const mdocIssuerCountry = process.env.MDOC_ISSUER_COUNTRY || 'US'
  const mdocIssuerAuthority = process.env.MDOC_ISSUER_AUTHORITY || 'Heka'
  const mdocDefaultDocType = process.env.MDOC_DEFAULT_DOCTYPE || 'org.iso.18013.5.1.mDL'

  // mdoc issuer certificate profile: 'mdl' (ISO 18013-5 / AAMVA) or an EU profile ('mdl-eu' / 'eudi-pid' /
  // 'eudi-eaa', see mdoc-issuer-ca/certificate-profiles.ts). EU profiles require the two values below;
  // unknown names fail fast.
  const mdocIssuerProfile = process.env.MDOC_ISSUER_PROFILE || 'mdl'
  if (!isProfileName(mdocIssuerProfile)) {
    throw new Error(
      `MDOC_ISSUER_PROFILE has an unknown value '${mdocIssuerProfile}' (allowed: ${PROFILE_NAMES.join(', ')})`,
    )
  }
  const mdocIssuerOrganizationIdentifier = process.env.MDOC_ISSUER_ORGANIZATION_IDENTIFIER ?? ''
  // The operator's certificate-policy OID (EN 319 412-2 §4.3.3 — the extension is mandatory on EU sign/seal
  // certificates; typical values are the EN 319 411-1 NCP / LCP identifiers or a private arc). Required for
  // EU profiles; ignored by the mDL/US profile.
  const mdocIssuerCertificatePolicyOid = process.env.MDOC_ISSUER_CERTIFICATE_POLICY_OID ?? ''

  // The Heka **scheme trust lists** (GET /trust-list/*): TS 119 602 LoTEs of the anchors Heka is scheme
  // operator for — the tenants' issuer certificates (IACA + SD-JWT issuer registries) plus the
  // operator-curated partner anchors below (PEM blocks or comma/whitespace-separated base64 DER; empty by
  // default), which the `config` verifier source trusts too.
  const trustListSchemeOperator = process.env.TRUST_LIST_SCHEME_OPERATOR || mdocIssuerAuthority
  const trustListPartnerCertificates = parsePartnerCertificates(process.env.TRUST_LIST_PARTNER_CERTIFICATES ?? '')
  // Optional discovery pointers served in the /trust-list index — a JSON array of
  // { location, signerCertificates: string[], loteType?, schemeOperatorName? } (e.g. the Commission LoTEs
  // with their OJEU-published signer certificates). Invalid JSON / shape fails fast at startup.
  const trustListPointers = parseTrustListPointers(process.env.TRUST_LIST_POINTERS ?? '')

  // Source 'lotl': the EU List of Trusted Lists and the national XML lists it points to. The list of lists is
  // verified against EU_LOTL_SIGNER_CERTIFICATES (PEM blocks or comma/whitespace-separated base64 DER) or, when that
  // is unset, against the signer set shipped in @owf/eudi-tl; each national list against the signers the list of
  // lists publishes for it. EU_LOTL_SCHEME_TERRITORIES limits the Member States (empty = all).
  const euLotlUrl = process.env.EU_LOTL_URL || 'https://ec.europa.eu/tools/lotl/eu-lotl.xml'
  if (!isHttpUrl(euLotlUrl)) throw new Error('EU_LOTL_URL must be an http(s) URL')
  const euLotlSignerCertificates = parseSignerCertificates(process.env.EU_LOTL_SIGNER_CERTIFICATES ?? '').map(
    (certificate) => parseListSignerCertificate(certificate, 'EU_LOTL_SIGNER_CERTIFICATES'),
  )
  const euLotlSchemeTerritories = splitCommaList(process.env.EU_LOTL_SCHEME_TERRITORIES ?? '')

  // Source 'lote': ETSI TS 119 602 Lists of Trusted Entities (PID providers, Pub-EAA providers), a JSON array of
  // { url, signerCertificates: string[], validation?: "profile" | "schema", territories?: string[] }. Each list is
  // verified against its own signer certificates only. Invalid JSON or shape fails fast at startup.
  const euLoteSources = parseEuLoteSources(process.env.EU_LOTE_SOURCES ?? '')

  // The credential types (mdoc doctype or SD-JWT VC vct, exact match) that count as person identification data: an
  // EU PID provider is trusted for these types and for no other, and no other EU provider is trusted for them.
  const euPidCredentialTypes = splitCommaList(
    process.env.EU_PID_CREDENTIAL_TYPES || 'eu.europa.ec.eudi.pid.1,urn:eudi:pid:1',
  )

  // Trust anchors the service consults when IT verifies credentials (relying-party role) — a
  // comma-separated union. 'registry' = the tenants' own issuer anchors (IACA registry for mdoc, the
  // service root for SD-JWT VC x5c chains); 'config' = TRUST_LIST_PARTNER_CERTIFICATES; 'lotl' / 'lote' =
  // the EU lists configured above, fetched in the background and cached (never inside a verification).
  // Unknown values fail fast at startup.
  const verifierTrustSources = (process.env.VERIFIER_TRUST_SOURCES || 'registry,config')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean) as ('registry' | 'config' | 'lotl' | 'lote')[]
  for (const source of verifierTrustSources) {
    if (!['registry', 'config', 'lotl', 'lote'].includes(source)) {
      throw new Error(
        `VERIFIER_TRUST_SOURCES contains an unknown source '${source}' (allowed: registry, config, lotl, lote)`,
      )
    }
  }
  // Without a list to read, the source would contribute nothing and nobody would notice: refuse to start instead
  if (verifierTrustSources.includes('lote') && euLoteSources.length === 0) {
    throw new Error('VERIFIER_TRUST_SOURCES includes lote, which requires EU_LOTE_SOURCES to name at least one list')
  }
  // How often the EU sources of the verifier trust set are re-fetched (seconds; default daily).
  const verifierTrustRefreshSeconds = Number(process.env.VERIFIER_TRUST_REFRESH_SECONDS || '86400')
  if (!Number.isInteger(verifierTrustRefreshSeconds) || verifierTrustRefreshSeconds <= 0) {
    throw new Error('VERIFIER_TRUST_REFRESH_SECONDS must be a positive integer number of seconds')
  }
  // A longer delay overflows Node's timer, which then fires at once, again and again
  if (verifierTrustRefreshSeconds > MAX_TIMER_SECONDS) {
    throw new Error(
      `VERIFIER_TRUST_REFRESH_SECONDS is at most ${MAX_TIMER_SECONDS} (about 24 days), the longest delay of a Node.js timer`,
    )
  }

  const accessCertificate = parseAccessCertificateIdentity(process.env)

  const indyEndorserSeed = process.env.INDY_ENDORSER_SEED ?? INSECURE_DEFAULTS.INDY_ENDORSER_SEED
  //const indyEndorserId = process.env.INDY_ENDORSER_ID ?? ''
  const indyEndorserDid = process.env.INDY_ENDORSER_DID ?? 'did:indy:bcovrin:test:4bbYgjU6JbV4DShPbGoQcA'
  // Ledgers whose auth rules require an endorser for DIDs without a role also need it on updates and deactivations
  const indyEndorseDidChanges = process.env.INDY_ENDORSE_DID_CHANGES === 'true'

  const indyBesuChainId = process.env.INDY_BESU_CHAIN_ID ? parseInt(process.env.INDY_BESU_CHAIN_ID) : 1337
  const indyBesuNodeAddress = process.env.INDY_BESU_NODE_ADDRESS ?? 'http://localhost:8545'
  const indyBesuNetwork = process.env.INDY_BESU_NETWORK ?? 'testnet'
  const indyBesuEndorserPrivateKey = didMethods.includes('indybesu')
    ? parseIndyBesuEndorserKey(
        process.env.INDY_BESU_ENDORSER_PRIVATE_KEY ?? INSECURE_DEFAULTS.INDY_BESU_ENDORSER_PRIVATE_KEY,
      )
    : (process.env.INDY_BESU_ENDORSER_PRIVATE_KEY ?? INSECURE_DEFAULTS.INDY_BESU_ENDORSER_PRIVATE_KEY)
  const indyBesuEndorseDidChanges = process.env.INDY_BESU_ENDORSE_DID_CHANGES === 'true'

  const hederaNetwork: HederaNetwork = (process.env.HEDERA_NETWORK as HederaNetwork) ?? 'testnet'
  const hederaOperatorId = process.env.HEDERA_OPERATOR_ID ?? '0.0.5489553'
  const hederaOperatorKey = process.env.HEDERA_OPERATOR_KEY ?? INSECURE_DEFAULTS.HEDERA_OPERATOR_KEY

  // The OID4VC router is the only surface that has to be publicly reachable
  // over https (wallets reject non-https `display[].logo.uri`). Serve uploaded
  // files (logos) from the same express app so a single tunnel covers both the
  // issuer metadata and the images it references; point
  // FILE_STORAGE_FS_PUBLIC_URL at AGENT_OID4VCI_ENDPOINT to use it.
  const oid4VcApp = express()
  oid4VcApp.use(express.static(resolve(new FileSystemConfig().path)))

  const oidConfig = {
    port: oid4VcPort,
    path: '/oid4vci',
    issuanceEndpoint: oid4VciEndpoint + '/oid4vci',
    verificationEndpoint: oid4VciEndpoint + '/oid4vp',
    app: oid4VcApp,
  }

  const initConfig: InitConfig = {
    autoUpdateStorageOnStartup: true,
    allowInsecureHttpUrls: true,
  }

  const didCommConfig: DidCommModuleConfigOptions = {
    endpoints: [httpEndpoint, wsEndpoint],
  }

  const askarStoreConfig: AskarModuleConfigStoreOptions = {
    id: `${label}-wallet-id`,
    key: walletKey,
    database: {
      type: 'postgres',
      config: {
        host: `${walletPostgresHost}:${walletPostgresPort}`,
      },
      credentials: {
        account: walletPostgresUser,
        password: walletPostgresPass,
      },
    },
  }

  const credentialsConfiguration: CredentialsConfiguration = {
    [ProtocolType.Oid4vc]: {
      credentials: [
        OpenId4VciCredentialFormatProfile.SdJwtVc,
        OpenId4VciCredentialFormatProfile.JwtVcJson,
        OpenId4VciCredentialFormatProfile.JwtVcJsonLd,
        OpenId4VciCredentialFormatProfile.MsoMdoc,
      ],
      networks: ['key', 'hedera'],
    },
    [ProtocolType.Aries]: {
      credentials: [AriesCredentialFormat.AnoncredsW3c, AriesCredentialFormat.AnoncredsIndy],
      networks: ['indy', 'hedera'],
    },
  }

  return {
    httpPort,
    wsPort,
    autoAcceptMediationRequests,
    networks,
    httpEndpoint,
    wsEndpoint,
    initConfig,
    askarStoreConfig,
    oidConfig,
    didCommConfig,
    didMethods,
    mdocIssuerCountry,
    mdocIssuerAuthority,
    mdocDefaultDocType,
    mdocIssuerProfile,
    mdocIssuerOrganizationIdentifier,
    mdocIssuerCertificatePolicyOid,
    trustListSchemeOperator,
    trustListPartnerCertificates,
    trustListPointers,
    euLotlUrl,
    euLotlSignerCertificates,
    euLotlSchemeTerritories,
    euLoteSources,
    euPidCredentialTypes,
    verifierTrustSources,
    verifierTrustRefreshSeconds,
    accessCertificate,
    indyEndorserSeed,
    indyEndorserDid,
    indyEndorseDidChanges,
    indyBesuChainId,
    indyBesuNodeAddress,
    indyBesuNetwork,
    indyBesuEndorserPrivateKey,
    indyBesuEndorseDidChanges,
    hederaNetwork,
    hederaOperatorId,
    hederaOperatorKey,
    credentialsConfiguration,
  }
})

/**
 * The Indy-Besu endorser key, checked once at startup and normalised to 64 lower-case hex characters. The error never
 * contains the value: ethers puts an invalid key into its own message, which would otherwise reach API responses and
 * logs on the first did:indybesu write.
 */
function parseIndyBesuEndorserKey(value: string): string {
  const hex = normalizeHexPrivateKey(value)
  try {
    if (!hex) throw new Error('not 64 hex characters')
    // The scalar is checked when the public key is derived, not by the constructor
    void new SigningKey(`0x${hex}`).publicKey
  } catch {
    throw new Error('INDY_BESU_ENDORSER_PRIVATE_KEY is not a valid secp256k1 private key (64 hex characters)')
  }
  return hex
}
