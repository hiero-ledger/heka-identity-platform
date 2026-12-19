/**
 * Typed client for the Heka Identity Service REST API.
 *
 * Only the endpoints this demo needs. Every SD-JWT VC Heka issues carries a `status` claim (IETF
 * Token Status List) that the service sets itself; revocation goes through the issuance session.
 */

import axios, { AxiosInstance } from 'axios'

export interface DidDocument {
  id: string
  [key: string]: unknown
}

export interface SdJwtCredentialConfig {
  format: 'vc+sd-jwt'
  id: string
  vct: string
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

export class IdentityServiceClient {
  private readonly api: AxiosInstance

  public constructor(
    private readonly baseUrl: string,
    accessToken: string
  ) {
    this.api = axios.create({
      baseURL: baseUrl,
      headers: { Authorization: `Bearer ${accessToken}` },
      timeout: INTERACTIVE_TIMEOUT_MS,
    })
  }

  // ---------- DIDs ----------

  /** Create a public DID. `hedera` anchors it on the Hedera network (see docs/hedera.md). */
  public async createDid(method: 'hedera' | 'key' | 'indy'): Promise<DidDocument> {
    const { data } = await this.api.post<DidDocument>('/dids', { method }, LEDGER)
    return data
  }

  /** Provisions public DIDs for all enabled methods plus issuer/verifier records. Returns a did:key. */
  public async prepareWallet(): Promise<string> {
    const { data } = await this.api.post<{ did: string }>('/prepare-wallet', undefined, LEDGER)
    return data.did
  }

  // ---------- OID4VC issuance ----------

  public async createIssuer(publicIssuerId: string, credentialsSupported: SdJwtCredentialConfig[]) {
    const { data } = await this.api.post('/openid4vc/issuer', { publicIssuerId, credentialsSupported }, LEDGER)
    return data as { id: string; publicIssuerId: string }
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

export function identityServiceFromEnv(): IdentityServiceClient {
  const url = process.env.IDENTITY_SERVICE_URL
  const token = process.env.IDENTITY_SERVICE_ACCESS_TOKEN
  if (!url || !token) {
    throw new Error('IDENTITY_SERVICE_URL and IDENTITY_SERVICE_ACCESS_TOKEN must be set (see .env.example)')
  }
  return new IdentityServiceClient(url, token)
}
