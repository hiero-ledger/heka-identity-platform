/**
 * The demo's network: how its processes reach the sellers' sites.
 *
 * The sellers publish under `https://<seller>.example` with no port, as a real deployment would,
 * and the publisher profile accepts exactly that origin. Locally all four sites are one HTTPS
 * server on `SITES_PORT` (port 443 is often taken), so this fetch connects to that port for those
 * hosts, like curl's --connect-to: the URL, the Host header, SNI and the certificate check stay the
 * seller's. The certificate is the demo's own (certs/demo-cert.pem), trusted here and nowhere else.
 *
 * Every other URL goes to the platform fetch. Both are bounded by a timeout: a hung (not refused)
 * server must not freeze a verification.
 */

import { existsSync, readFileSync } from 'node:fs'
import { IncomingHttpHeaders } from 'node:http'
import { request } from 'node:https'

import { SELLERS } from './cast'
import { DEMO_CERT_PATH } from '../sites/certs'

export interface SitesNetwork {
  /** Where the sites server listens. */
  address: string
  port: number
  /** Hostnames served by the sites server. */
  hosts: string[]
  /** The certificate the sites present. Read on every connection: the sites generate it when they first start. */
  caPath: string
}

export const DEFAULT_SITES_PORT = 8443

export function sitesNetworkFromEnv(env: NodeJS.ProcessEnv = process.env): SitesNetwork {
  return {
    address: env.SITES_ADDRESS ?? '127.0.0.1',
    port: Number(env.SITES_PORT ?? DEFAULT_SITES_PORT),
    hosts: SELLERS.map((seller) => seller.domain),
    caPath: DEMO_CERT_PATH,
  }
}

function toHeaders(incoming: IncomingHttpHeaders): Headers {
  const headers = new Headers()
  for (const [name, value] of Object.entries(incoming)) {
    if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value)
  }
  return headers
}

function requestUrl(input: string | URL | Request): URL {
  return new URL(input instanceof Request ? input.url : String(input))
}

/** A fetch that reaches the sellers' sites through `network` and everything else directly. */
export function sitesFetch(network: SitesNetwork, timeoutMs = 5_000, fallback: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    const url = requestUrl(input)
    if (url.protocol !== 'https:' || url.port !== '' || !network.hosts.includes(url.hostname)) {
      return fallback(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(timeoutMs) })
    }
    const method = init?.method ?? 'GET'
    if (method !== 'GET') throw new Error(`the publisher sites are read-only, not ${method}`)

    return new Promise<Response>((resolve, reject) => {
      const outgoing = request(
        {
          host: network.address,
          port: network.port,
          method,
          path: `${url.pathname}${url.search}`,
          // The seller's name in SNI, the Host header and the certificate check.
          servername: url.hostname,
          headers: { host: url.hostname, accept: '*/*' },
          // Without the file the platform's CAs apply, which do not know the demo certificate: refused.
          ca: existsSync(network.caPath) ? readFileSync(network.caPath, 'utf8') : undefined,
          timeout: timeoutMs,
          signal: init?.signal ?? undefined,
        },
        (incoming) => {
          const chunks: Buffer[] = []
          incoming.on('data', (chunk: Buffer) => chunks.push(chunk))
          incoming.on('error', reject)
          incoming.on('end', () => {
            const status = incoming.statusCode ?? 502
            const body = [204, 205, 304].includes(status) ? null : new Uint8Array(Buffer.concat(chunks))
            resolve(new Response(body, { status, headers: toHeaders(incoming.headers) }))
          })
        }
      )
      outgoing.on('timeout', () => outgoing.destroy(new Error(`no answer from ${url.hostname} within ${timeoutMs} ms`)))
      outgoing.on('error', reject)
      outgoing.end()
    })
  }
}

/** The demo fetch, configured from the environment. */
export function demoFetch(env: NodeJS.ProcessEnv = process.env): typeof fetch {
  return sitesFetch(sitesNetworkFromEnv(env))
}
