/**
 * Typed client for the Heka Identity Service REST API.
 *
 * Only the endpoints this demo needs. Every SD-JWT VC Heka issues carries a `status` claim (IETF
 * Token Status List) that the service sets itself; revocation goes through the issuance session.
 */

import axios, { AxiosError, AxiosInstance, InternalAxiosRequestConfig } from 'axios'

import { clientCredentialsTokenSource, HekaParty, partyCredentialsFromEnv, TokenSource } from './heka-auth'

export interface DidDocument {
  id: string
  [key: string]: unknown
}

/** How a wallet shows a credential or an issuer (OID4VCI display metadata). */
export interface DisplayMetadata {
  name: string
  description?: string
  background_color?: string
  text_color?: string
  logo?: { uri: string; alt_text?: string }
}

/**
 * One credential configuration of an issuer. Heka refuses members its API does not define, so
 * holder binding methods cannot be set: the metadata lists none, and a holder may bind to any DID.
 */
export interface SdJwtCredentialConfig {
  format: 'vc+sd-jwt'
  id: string
  vct: string
  display?: DisplayMetadata[]
}

export interface IssuanceOfferCredential {
  format: 'vc+sd-jwt'
  credentialSupportedId: string
  issuer: { method: 'did'; did: string }
  payload: Record<string, unknown>
  disclosureFrame: { _sd: string[] }
}

export interface IssuanceOfferResponse {
  issuanceSession: { id?: string; preAuthorizedCode?: string; state?: string; [key: string]: unknown }
  credentialOffer: string
}

export interface VerificationSessionResponse {
  verificationSession: { id: string; state: string; [key: string]: unknown }
  /** e.g. openid4vp://?client_id=...&request_uri=... */
  authorizationRequest: string
}

export interface VerificationSessionRecord {
  id: string
  state: string
  /** Set when `state` is `Error`: why the verifier rejected the presentation. */
  errorMessage?: string
  sharedAttributes?: Record<string, unknown>
  authorizationResponsePayload?: {
    vp_token?: unknown
    presentation_submission?: unknown
    [key: string]: unknown
  }
}

/** Interactive calls (sessions, offers, revocation) must fail fast: a poll every 2 s depends on them. */
const INTERACTIVE_TIMEOUT_MS = 15_000
/** Ledger writes really are slow: a did:hedera is anchored on testnet. */
const LEDGER = { timeout: 120_000 }

type RetriedRequest = InternalAxiosRequestConfig & { tokenRetried?: boolean }

export class IdentityServiceClient {
  private readonly api: AxiosInstance

  public constructor(
    private readonly baseUrl: string,
    private readonly tokens: TokenSource
  ) {
    this.api = axios.create({ baseURL: baseUrl, timeout: INTERACTIVE_TIMEOUT_MS })
    this.api.interceptors.request.use(async (config) => {
      config.headers.set('Authorization', `Bearer ${await this.tokens.get()}`)
      return config
    })
    // A token can be refused before its `exp` (the provider revoked it, the clocks differ): fetch a new one and
    // repeat the request once.
    this.api.interceptors.response.use(undefined, async (error: AxiosError) => {
      const config = error.config as RetriedRequest | undefined
      if (error.response?.status !== 401 || !config || config.tokenRetried) throw error
      config.tokenRetried = true
      this.tokens.invalidate()
      return this.api.request(config)
    })
  }

  /** A current access token of this party, for the notification WebSocket. */
  public accessToken(): Promise<string> {
    return this.tokens.get()
  }

  // ---------- DIDs ----------

  /** Create a public DID in this party's wallet; a ledger method anchors it on the ledger. */
  public async createDid(method: 'hedera' | 'indybesu' | 'key'): Promise<DidDocument> {
    const { data } = await this.api.post<DidDocument>('/dids', { method }, LEDGER)
    return data
  }

  /** The DID methods this Identity Service creates DIDs with (its `DID_METHODS`). */
  public async didMethods(): Promise<string[]> {
    const { data } = await this.api.get<{ methods: string[] }>('/dids/methods')
    return data.methods
  }

  /** The DIDs of this party's wallet. */
  public async ownDids(): Promise<DidDocument[]> {
    const { data } = await this.api.get<DidDocument[]>('/dids', { params: { own: true } })
    return data
  }

  /** Provisions public DIDs for all enabled methods plus issuer/verifier records. Returns a did:key. */
  public async prepareWallet(): Promise<string> {
    const { data } = await this.api.post<{ did: string }>('/prepare-wallet', undefined, LEDGER)
    return data.did
  }

  // ---------- OID4VC issuance ----------

  public async createIssuer(
    publicIssuerId: string,
    credentialsSupported: SdJwtCredentialConfig[],
    display?: DisplayMetadata[]
  ) {
    const { data } = await this.api.post('/openid4vc/issuer', { publicIssuerId, credentialsSupported, display }, LEDGER)
    return data as { id: string; publicIssuerId: string }
  }

  /** Replace an existing issuer's credential configurations and display. */
  public async updateIssuer(
    publicIssuerId: string,
    credentialsSupported: SdJwtCredentialConfig[],
    display?: DisplayMetadata[]
  ) {
    await this.api.put(`/openid4vc/issuer/${encodeURIComponent(publicIssuerId)}`, {
      action: 'replace',
      credentialsSupported,
      display,
    })
  }

  /** Create the issuer, or bring an existing one to these configurations: a re-run of the seed is a no-op. */
  public async ensureIssuer(
    publicIssuerId: string,
    credentialsSupported: SdJwtCredentialConfig[],
    display?: DisplayMetadata[]
  ) {
    try {
      await this.createIssuer(publicIssuerId, credentialsSupported, display)
      return 'created' as const
    } catch (error) {
      const status = (error as AxiosError).response?.status
      if (status === undefined || status >= 500) throw error
      await this.updateIssuer(publicIssuerId, credentialsSupported, display)
      return 'updated' as const
    }
  }

  public async createIssuanceOffer(
    publicIssuerId: string,
    credentials: IssuanceOfferCredential[]
  ): Promise<IssuanceOfferResponse> {
    const { data } = await this.api.post<IssuanceOfferResponse>('/openid4vc/issuance-session/offer', {
      publicIssuerId,
      credentials,
    })
    return data
  }

  // ---------- OID4VP verification ----------

  public async createVerificationSession(body: {
    publicVerifierId: string
    requestSigner: { method: 'did'; did: string }
    presentationExchange?: { definition: unknown }
    /** OID4VP 1.0: Heka answers with a request whose vp_token is keyed by credential query id. */
    dcql?: { query: unknown }
  }): Promise<VerificationSessionResponse> {
    const { data } = await this.api.post<VerificationSessionResponse>('/openid4vc/verification-session/request', body)
    return data
  }

  /**
   * The record Heka keeps for a verification session. After `ResponseVerified` it also carries the
   * parsed authorization response — the `vp_token` is what a relying party evaluates, because
   * `sharedAttributes` strips `iss` and `cnf` and this demo needs both.
   */
  public async getVerificationSession(id: string): Promise<VerificationSessionRecord> {
    const { data } = await this.api.get<VerificationSessionRecord>(`/openid4vc/verification-session/${id}`)
    return data
  }

  /** Origin of the Identity Service — the only place this issuer's status lists may live. */
  public get baseOrigin(): string {
    return new URL(this.baseUrl).origin
  }

  // ---------- Revocation ----------

  /** Revoke every credential of an issuance session: its token status list entries become invalid. */
  public async revokeIssuanceSession(issuanceSessionId: string): Promise<void> {
    await this.api.post(`/openid4vc/issuance-session/${issuanceSessionId}/revoke`)
  }

  /** WebSocket URL for issuance/verification notifications. */
  public notificationsUrl(): string {
    return `${this.baseUrl.replace(/^http/, 'ws').replace(/\/$/, '')}/notifications`
  }
}

/** The Identity Service as one party of the demo: its client, its token and so its wallet. */
export function identityServiceFor(party: HekaParty, env: NodeJS.ProcessEnv = process.env): IdentityServiceClient {
  const url = env.IDENTITY_SERVICE_URL || 'http://localhost:3000'
  return new IdentityServiceClient(url, clientCredentialsTokenSource(partyCredentialsFromEnv(party, env)))
}
