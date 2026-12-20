/**
 * The demo fetch against a real local HTTPS server: a seller's origin with no port reaches the
 * sites' port, with the seller's name in SNI and Host and the certificate checked against the
 * demo's own.
 */

import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer, Server } from 'node:https'
import { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import selfsigned from 'selfsigned'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { sitesFetch, SitesNetwork } from '../sites-fetch'

const HOST = 'maple-homes.example'

function certificate(names: string[]) {
  const altNames = names.map((value) => ({ type: 2, value }))
  return selfsigned.generate([{ name: 'commonName', value: names[0] }], {
    days: 1,
    keySize: 2048,
    algorithm: 'sha256',
    extensions: [
      { name: 'basicConstraints', cA: true },
      { name: 'subjectAltName', altNames },
    ],
  })
}

let server: Server
let network: SitesNetwork
const seen: Array<{ host?: string; servername?: string; path?: string }> = []

beforeAll(async () => {
  const pems = certificate([HOST])
  const dir = mkdtempSync(join(tmpdir(), 'sites-fetch-'))
  writeFileSync(join(dir, 'cert.pem'), pems.cert)
  server = createServer({ cert: pems.cert, key: pems.private }, (req, res) => {
    seen.push({ host: req.headers.host, servername: (req.socket as { servername?: string }).servername, path: req.url })
    if (req.url === '/missing') {
      res.writeHead(404).end('not found')
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  network = {
    address: '127.0.0.1',
    port: (server.address() as AddressInfo).port,
    hosts: [HOST],
    caPath: join(dir, 'cert.pem'),
  }
})

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))

describe('sitesFetch', () => {
  it('reaches a seller origin through the sites port, as that seller', async () => {
    const response = await sitesFetch(network)(`https://${HOST}/.well-known/ai-catalog.json?x=1`)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
    expect(response.headers.get('content-type')).toBe('application/json')
    expect(seen.at(-1)).toEqual({ host: HOST, servername: HOST, path: '/.well-known/ai-catalog.json?x=1' })
  })

  it('passes an HTTP error through as a response', async () => {
    const response = await sitesFetch(network)(`https://${HOST}/missing`)
    expect(response.status).toBe(404)
    expect(response.ok).toBe(false)
  })

  it('refuses a certificate that is not the demo one', async () => {
    const other = mkdtempSync(join(tmpdir(), 'sites-fetch-other-'))
    writeFileSync(join(other, 'cert.pem'), certificate([HOST]).cert)
    await expect(sitesFetch({ ...network, caPath: join(other, 'cert.pem') })(`https://${HOST}/`)).rejects.toThrow()
  })

  it('leaves every other URL to the platform fetch, and writes to no site', async () => {
    const fallback = vi.fn(async () => new Response('elsewhere')) as unknown as typeof fetch
    const fetchFn = sitesFetch(network, 5_000, fallback)
    for (const url of ['https://example.org/', `http://${HOST}/`, `https://${HOST}:8443/`]) {
      expect(await (await fetchFn(url)).text()).toBe('elsewhere')
    }
    expect(fallback).toHaveBeenCalledTimes(3)
    await expect(fetchFn(`https://${HOST}/`, { method: 'POST' })).rejects.toThrow('read-only')
  })
})
