/**
 * Development TLS for the publisher sites.
 *
 * Catalogs and DID Configurations are served over HTTPS even locally, so the sites need a
 * certificate for the sellers' domains. The demo generates one self-signed certificate covering
 * all of them and writes it to `certs/`; the demo's own fetch trusts it (src/shared/sites-fetch.ts)
 * and nothing else has to. A certificate that does not cover the current cast is replaced.
 *
 * To use mkcert instead, put `demo-cert.pem` and `demo-key.pem` covering the domains into `certs/`.
 */

import { X509Certificate } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

import selfsigned from 'selfsigned'

export interface DemoTls {
  cert: string
  key: string
  certPath: string
}

const CERTS_DIR = resolve(process.cwd(), 'certs')
export const DEMO_CERT_PATH = resolve(CERTS_DIR, 'demo-cert.pem')
const KEY_PATH = resolve(CERTS_DIR, 'demo-key.pem')

function covers(certPem: string, domains: string[]): boolean {
  const names = (new X509Certificate(certPem).subjectAltName ?? '').split(', ')
  return domains.every((domain) => names.includes(`DNS:${domain}`))
}

export function ensureDemoTls(domains: string[]): DemoTls {
  if (existsSync(DEMO_CERT_PATH) && existsSync(KEY_PATH)) {
    const cert = readFileSync(DEMO_CERT_PATH, 'utf8')
    if (covers(cert, domains)) return { cert, key: readFileSync(KEY_PATH, 'utf8'), certPath: DEMO_CERT_PATH }
  }

  const altNames = [
    ...domains.map((domain) => ({ type: 2, value: domain })),
    { type: 2, value: 'localhost' },
    { type: 7, ip: '127.0.0.1' },
  ]

  const pems = selfsigned.generate([{ name: 'commonName', value: domains[0] }], {
    days: 825,
    keySize: 2048,
    algorithm: 'sha256',
    extensions: [
      { name: 'basicConstraints', cA: true },
      { name: 'subjectAltName', altNames },
    ],
  })

  mkdirSync(CERTS_DIR, { recursive: true })
  writeFileSync(DEMO_CERT_PATH, pems.cert)
  writeFileSync(KEY_PATH, pems.private)
  console.log(`[sites] generated a development certificate for ${domains.join(', ')}`)

  return { cert: pems.cert, key: pems.private, certPath: DEMO_CERT_PATH }
}
