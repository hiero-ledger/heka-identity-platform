/**
 * Access tokens for the Identity Service.
 *
 * The Identity Service accepts only access tokens of the platform's OIDC provider (Keycloak or
 * Auth0), verified against the provider's keys. Each party of the demo is a confidential client
 * with a service account (OAuth 2.0 client credentials grant): its token's subject, role and
 * organization give it its own Heka wallet, so the registrar, the bank and every seller agent are
 * separate tenants, as separate organizations would be. The clients are in keycloak/demo-realm.json.
 *
 * Tokens are short-lived (5 minutes in the platform realm), so a token source asks for a new one
 * shortly before the current one expires, and again whenever the service answers 401.
 */

export interface TokenSource {
  /** A valid access token; a new one is fetched first when the current one is close to expiry. */
  get(): Promise<string>
  /** Drop the cached token (after a 401) so the next `get()` fetches a new one. */
  invalidate(): void
}

/** Renew this long before expiry: a request started just before `exp` must not arrive after it. */
const RENEW_MARGIN_MS = 30_000
/** When the token response carries no `expires_in`. */
const DEFAULT_LIFETIME_MS = 60_000

export interface ClientCredentials {
  tokenUrl: string
  clientId: string
  clientSecret: string
  /** Extra form fields, e.g. `{ audience: 'https://heka-identity' }` for Auth0. */
  extraParams?: Record<string, string>
}

export function clientCredentialsTokenSource(
  credentials: ClientCredentials,
  fetchFn: typeof fetch = fetch,
  now: () => number = Date.now
): TokenSource {
  let token: string | undefined
  let expiresAt = 0
  let inflight: Promise<string> | undefined

  async function fetchToken(): Promise<string> {
    const response = await fetchFn(credentials.tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: credentials.clientId,
        client_secret: credentials.clientSecret,
        ...credentials.extraParams,
      }),
      signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw new Error(`token request for '${credentials.clientId}' failed: HTTP ${response.status} ${detail}`.trim())
    }
    const body = (await response.json()) as { access_token?: string; expires_in?: number }
    if (!body.access_token) throw new Error(`token response for '${credentials.clientId}' has no access_token`)
    token = body.access_token
    expiresAt = now() + (typeof body.expires_in === 'number' ? body.expires_in * 1000 : DEFAULT_LIFETIME_MS)
    return token
  }

  return {
    async get() {
      if (token && now() < expiresAt - RENEW_MARGIN_MS) return token
      // Callers that ask at once share one request.
      inflight ??= fetchToken().finally(() => {
        inflight = undefined
      })
      return inflight
    },
    invalidate() {
      token = undefined
      expiresAt = 0
    },
  }
}

/** The demo's parties that act in the Identity Service, each with its own client and wallet. */
export const HEKA_PARTIES = ['registrar', 'bank', 'seller-one', 'seller-two', 'seller-three', 'seller-four'] as const
export type HekaParty = (typeof HEKA_PARTIES)[number]

/** The client of a party in keycloak/demo-realm.json. */
export function demoClientId(party: HekaParty): string {
  return `a2a-real-estate-${party}`
}

/** The development secret of a party's client in keycloak/demo-realm.json; public on purpose. */
export function demoClientSecret(party: HekaParty): string {
  return `dev-only-a2a-real-estate-${party}-secret`
}

const DEFAULT_TOKEN_URL = 'http://localhost:8080/realms/heka-platform/protocol/openid-connect/token'

/** e.g. `seller-one` → `SELLER_ONE`, for the per-party overrides in the environment. */
const envSuffix = (party: HekaParty) => party.toUpperCase().replace(/-/g, '_')

/**
 * The credentials of a party from the environment: `OIDC_TOKEN_URL`, optional `OIDC_TOKEN_PARAMS`
 * (JSON), and per party `HEKA_CLIENT_ID_<PARTY>` / `HEKA_CLIENT_SECRET_<PARTY>`, which default to
 * the clients of keycloak/demo-realm.json. An Auth0 tenant sets all of them.
 */
export function partyCredentialsFromEnv(party: HekaParty, env: NodeJS.ProcessEnv = process.env): ClientCredentials {
  const suffix = envSuffix(party)
  let extraParams: Record<string, string> | undefined
  if (env.OIDC_TOKEN_PARAMS) {
    try {
      extraParams = JSON.parse(env.OIDC_TOKEN_PARAMS) as Record<string, string>
    } catch {
      throw new Error('OIDC_TOKEN_PARAMS must be a JSON object, e.g. {"audience":"https://heka-identity"}')
    }
  }
  return {
    tokenUrl: env.OIDC_TOKEN_URL || DEFAULT_TOKEN_URL,
    clientId: env[`HEKA_CLIENT_ID_${suffix}`] || demoClientId(party),
    clientSecret: env[`HEKA_CLIENT_SECRET_${suffix}`] || demoClientSecret(party),
    extraParams,
  }
}
