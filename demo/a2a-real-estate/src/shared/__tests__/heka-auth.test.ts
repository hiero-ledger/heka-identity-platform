import { createServer, IncomingMessage, Server } from 'node:http'
import { AddressInfo } from 'node:net'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { clientCredentialsTokenSource, demoClientId, partyCredentialsFromEnv, TokenSource } from '../heka-auth'
import { IdentityServiceClient } from '../identity-service'

const CREDENTIALS = { tokenUrl: 'http://idp/token', clientId: 'a2a-real-estate-bank', clientSecret: 's3cret' }

/** A token endpoint that answers with `token-1`, `token-2`, … and records each form it receives. */
function tokenEndpoint(expiresIn = 300) {
  const forms: URLSearchParams[] = []
  const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
    forms.push(new URLSearchParams(String(init?.body)))
    return new Response(JSON.stringify({ access_token: `token-${forms.length}`, expires_in: expiresIn }), {
      status: 200,
    })
  }) as unknown as typeof fetch
  return { fetchFn, forms }
}

describe('clientCredentialsTokenSource', () => {
  it('asks for a token with the client credentials grant, and reuses it while it is fresh', async () => {
    const { fetchFn, forms } = tokenEndpoint()
    const tokens = clientCredentialsTokenSource({ ...CREDENTIALS, extraParams: { audience: 'https://heka' } }, fetchFn)

    expect(await tokens.get()).toBe('token-1')
    expect(await tokens.get()).toBe('token-1')
    expect(forms).toHaveLength(1)
    expect(Object.fromEntries(forms[0])).toEqual({
      grant_type: 'client_credentials',
      client_id: 'a2a-real-estate-bank',
      client_secret: 's3cret',
      audience: 'https://heka',
    })
  })

  it('asks for a new token shortly before the current one expires', async () => {
    const { fetchFn } = tokenEndpoint(300)
    let now = 0
    const tokens = clientCredentialsTokenSource(CREDENTIALS, fetchFn, () => now)

    expect(await tokens.get()).toBe('token-1')
    now = 260_000 // 40 s before expiry: still fresh
    expect(await tokens.get()).toBe('token-1')
    now = 275_000 // 25 s before expiry: inside the renewal margin
    expect(await tokens.get()).toBe('token-2')
  })

  it('shares one request between callers that ask at once', async () => {
    const { fetchFn, forms } = tokenEndpoint()
    const tokens = clientCredentialsTokenSource(CREDENTIALS, fetchFn)

    const all = await Promise.all([tokens.get(), tokens.get(), tokens.get()])
    expect(all).toEqual(['token-1', 'token-1', 'token-1'])
    expect(forms).toHaveLength(1)
  })

  it('fetches a new token after invalidate', async () => {
    const { fetchFn } = tokenEndpoint()
    const tokens = clientCredentialsTokenSource(CREDENTIALS, fetchFn)

    await tokens.get()
    tokens.invalidate()
    expect(await tokens.get()).toBe('token-2')
  })

  it('names the client when the provider refuses, and tries again on the next call', async () => {
    let refuse = true
    const fetchFn = vi.fn(async () =>
      refuse
        ? new Response('{"error":"unauthorized_client"}', { status: 401 })
        : new Response(JSON.stringify({ access_token: 'token-ok', expires_in: 300 }), { status: 200 })
    ) as unknown as typeof fetch
    const tokens = clientCredentialsTokenSource(CREDENTIALS, fetchFn)

    await expect(tokens.get()).rejects.toThrow(/token request for 'a2a-real-estate-bank' failed: HTTP 401/)
    refuse = false
    expect(await tokens.get()).toBe('token-ok')
  })
})

describe('partyCredentialsFromEnv', () => {
  it('defaults to the client of the demo realm in the demo Keycloak', () => {
    expect(partyCredentialsFromEnv('seller-one', {})).toEqual({
      tokenUrl: 'http://localhost:8080/realms/heka-platform/protocol/openid-connect/token',
      clientId: 'a2a-real-estate-seller-one',
      clientSecret: 'dev-only-a2a-real-estate-seller-one-secret',
      extraParams: undefined,
    })
  })

  it('takes another provider and its own clients from the environment', () => {
    const env = {
      OIDC_TOKEN_URL: 'https://tenant.auth0.com/oauth/token',
      OIDC_TOKEN_PARAMS: '{"audience":"https://heka-identity"}',
      HEKA_CLIENT_ID_SELLER_ONE: 'abc',
      HEKA_CLIENT_SECRET_SELLER_ONE: 'xyz',
    }
    expect(partyCredentialsFromEnv('seller-one', env)).toEqual({
      tokenUrl: 'https://tenant.auth0.com/oauth/token',
      clientId: 'abc',
      clientSecret: 'xyz',
      extraParams: { audience: 'https://heka-identity' },
    })
    // Another party keeps its defaults.
    expect(partyCredentialsFromEnv('bank', env).clientId).toBe(demoClientId('bank'))
  })

  it('refuses token parameters that are not JSON', () => {
    expect(() => partyCredentialsFromEnv('bank', { OIDC_TOKEN_PARAMS: 'audience=x' })).toThrow(/must be a JSON object/)
  })
})

describe('IdentityServiceClient authentication', () => {
  let server: Server | undefined

  afterEach(() => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())))

  /** A stand-in Identity Service that refuses `token-1` and accepts any other token. */
  async function identityService(): Promise<{ url: string; seen: string[] }> {
    const seen: string[] = []
    server = createServer((request: IncomingMessage, response) => {
      const authorization = request.headers.authorization ?? ''
      seen.push(authorization)
      if (authorization === 'Bearer token-1') {
        response.writeHead(401).end('{"message":"Unauthorized"}')
        return
      }
      response.writeHead(200, { 'content-type': 'application/json' }).end('{"did":"did:key:z6Mk"}')
    })
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
    return { url: `http://127.0.0.1:${(server!.address() as AddressInfo).port}`, seen }
  }

  it('sends the token, and after a 401 fetches a new one and repeats the request once', async () => {
    const { url, seen } = await identityService()
    const { fetchFn } = tokenEndpoint()
    const tokens: TokenSource = clientCredentialsTokenSource(CREDENTIALS, fetchFn)
    const client = new IdentityServiceClient(url, tokens)

    expect(await client.prepareWallet()).toBe('did:key:z6Mk')
    expect(seen).toEqual(['Bearer token-1', 'Bearer token-2'])
  })

  it('gives up after one repeat when the new token is refused too', async () => {
    const { url, seen } = await identityService()
    const tokens: TokenSource = { get: async () => 'token-1', invalidate: vi.fn() }
    const client = new IdentityServiceClient(url, tokens)

    await expect(client.prepareWallet()).rejects.toMatchObject({ response: { status: 401 } })
    expect(seen).toHaveLength(2)
    expect(tokens.invalidate).toHaveBeenCalledTimes(1)
  })
})
