import { APIRequestContext, APIResponse } from '@playwright/test';
import type { BackendOptions } from '../fixtures/mobile-fixture';

/** An OID4VCI credential type an issuer offers (identity-service's credentialsSupported entry). */
export interface CredentialType {
  id: string;
  format: 'vc+sd-jwt';
  vct: string;
  /** The name the wallet shows; without it, or if it is empty, the wallet shows the vct. */
  display?: { name: string }[];
}

/** A W3C VC credential type: a JWT-signed one (jwt_vc_json) or a Data Integrity one (ldp_vc). */
export interface W3cCredentialType {
  id: string;
  format: 'jwt_vc_json' | 'ldp_vc';
  types: string[];
  /** JSON-LD contexts; ldp_vc needs them. */
  context?: string[];
}

export type AnyCredentialType = CredentialType | W3cCredentialType;

/** One credential of an offer: its type and its claims. */
export interface OfferedCredential {
  type: AnyCredentialType;
  claims: Record<string, string>;
  /**
   * SD-JWT VC only: issue every claim as selectively disclosable, so the wallet can present some
   * and withhold the rest. Without it, identity-service issues plain claims, always disclosed.
   */
  selective?: boolean;
}

/** The SD-JWT VC type the tests issue; its vct is the title of the card in the wallet. */
export const PLAYWRIGHT_SD_JWT: CredentialType = {
  id: 'PlaywrightE2ESdJwt',
  format: 'vc+sd-jwt',
  vct: 'https://example.com/playwright-e2e',
};

/** A second SD-JWT VC type, for offers and requests of two credentials. Its vct starts with the first one's. */
export const SECOND_SD_JWT: CredentialType = {
  id: 'PlaywrightE2ESdJwtSecond',
  format: 'vc+sd-jwt',
  vct: 'https://example.com/playwright-e2e-second',
};

/** An OID4VCI issuer other than the default one, e.g. to give it a name. */
export interface NamedIssuer {
  publicIssuerId: string;
  /** The name the wallet shows; if it is empty, the wallet shows the issuer's host. */
  name: string;
}

interface Did {
  id: string;
}

interface Issuer {
  credentialsSupported: { id: string }[];
}

interface OfferResponse {
  issuanceSession: { id: string; credentialOfferUri: string; userPin?: string };
}

/** A credential offer: its issuance session and the deep link a wallet opens. */
export interface CredentialOffer {
  sessionId: string;
  link: string;
  /** The transaction code the wallet's user must enter, if the offer needs one. */
  txCode?: string;
}

const PROOF_TYPES_SUPPORTED = { jwt: { proof_signing_alg_values_supported: ['EdDSA', 'ES256'] } };

/** The issuer metadata entry (credentialsSupported) of a credential type. */
const credentialSupported = (type: AnyCredentialType): Record<string, unknown> =>
  type.format === 'vc+sd-jwt'
    ? { ...type, proof_types_supported: PROOF_TYPES_SUPPORTED }
    : {
        id: type.id,
        format: type.format,
        credential_definition: {
          type: type.types,
          ...(type.context && { '@context': type.context }),
        },
        proof_types_supported: PROOF_TYPES_SUPPORTED,
      };

/** An offer's credentials entry: the type, the issuer DID and the claims, per format. */
const offeredCredential = (
  did: string,
  { type, claims, selective }: OfferedCredential,
): Record<string, unknown> => {
  const common = { credentialSupportedId: type.id, format: type.format, issuer: { method: 'did', did } };

  return type.format === 'vc+sd-jwt'
    ? {
        ...common,
        payload: claims,
        ...(selective && { disclosureFrame: { _sd: Object.keys(claims) } }),
      }
    : {
        ...common,
        type: type.types,
        ...(type.context && { '@context': type.context }),
        credentialSubject: claims,
      };
};

/** The verifier the tests send their presentation requests from; created on the first run. */
export const PLAYWRIGHT_VERIFIER_ID = 'playwright-e2e-verifier';

/** A presentation request: its verification session and the openid4vp:// link a wallet opens. */
export interface PresentationRequest {
  sessionId: string;
  link: string;
}

/** A claim a DCQL credential query asks for: its name, and optionally the values it must have. */
export type RequestedClaim = string | { name: string; values: string[] };

/** A DCQL credential query for an SD-JWT VC of the type (dc+sd-jwt). */
export const sdJwtQuery = (
  id: string,
  type: CredentialType,
  claims: RequestedClaim[],
): Record<string, unknown> => ({
  id,
  format: 'dc+sd-jwt',
  meta: { vct_values: [type.vct] },
  claims: claims.map(claim =>
    typeof claim === 'string' ? { path: [claim] } : { path: [claim.name], values: claim.values },
  ),
});

/** What an OpenID4VP request asks for and how the wallet answers it (identity-service's request body). */
export interface PresentationRequestOptions {
  /** A DCQL query: credentials (see sdJwtQuery) and optionally credential_sets. */
  dcql?: { credentials: Record<string, unknown>[]; credential_sets?: unknown[] };
  /** A DIF Presentation Exchange definition instead of DCQL; uses OpenID4VP draft 21. */
  presentationExchange?: Record<string, unknown>;
  /** direct_post (default) or direct_post.jwt, an encrypted response. */
  responseMode?: 'direct_post' | 'direct_post.jwt';
}

/** A DIDComm invitation: the link a wallet opens, and when it was created. */
export interface DidCommInvitation {
  link: string;
  createdAfter: Date;
}

interface DidCommConnection {
  id: string;
  state: string;
  createdAt: string;
}

/** A credential the wallet presented, as the verifier reports it. */
export interface PresentedCredential {
  credentialQueryId?: string;
  format: string;
  issuer?: string;
  vct?: string;
}

export interface VerificationSession {
  id: string;
  /** RequestCreated, RequestUriRetrieved, ResponseVerified or Error. */
  state: string;
  errorMessage?: string;
  sharedAttributes?: Record<string, unknown>;
  presentedCredentials?: PresentedCredential[];
}

// States a verification session does not leave.
const FINAL_SESSION_STATES = ['ResponseVerified', 'Error'];

/**
 * heka-identity-service's REST API, signed in with a client-credentials token. The client's tenant
 * holds one public DID: the tests reuse it and its OID4VCI issuer, and create them on the first run.
 */
export class IdentityService {
  private token = '';
  private tokenExpiresAt = 0;

  private constructor(
    private readonly request: APIRequestContext,
    private readonly backend: BackendOptions,
  ) {}

  /** Signs in with the client's credentials; later calls get a new token before it expires. */
  static async signIn(request: APIRequestContext, backend: BackendOptions): Promise<IdentityService> {
    const service = new IdentityService(request, backend);
    await service.refreshToken();

    return service;
  }

  private get baseUrl(): string {
    return this.backend.identityServiceUrl;
  }

  private async refreshToken(): Promise<void> {
    const response = await this.request.post(this.backend.tokenUrl, {
      form: {
        grant_type: 'client_credentials',
        client_id: this.backend.clientId,
        client_secret: this.backend.clientSecret,
      },
    });
    const { access_token: token, expires_in: expiresIn } = await IdentityService.json<{
      access_token: string;
      expires_in: number;
    }>(response, `token for ${this.backend.clientId}`);
    this.token = token;
    // A minute early, so a token never expires during a call.
    this.tokenExpiresAt = Date.now() + (expiresIn - 60) * 1_000;
  }

  /**
   * The tenant's did:key, which signs credentials and requests; created if it has none. Its other
   * DIDs are skipped: every DIDComm connection adds a did:peer, which cannot sign credentials.
   */
  async issuerDid(): Promise<string> {
    const own = await this.get<Did[]>('/dids?own=true');
    const didKey = own.find(did => did.id.startsWith('did:key:'));
    if (didKey) {
      return didKey.id;
    }

    return (await this.post<Did>('/dids', { method: 'key' })).id;
  }

  /**
   * Makes sure the OID4VCI issuer exists and offers the credential type. An issuer or a type that
   * exists is not updated: a new name needs a new id.
   */
  async ensureIssuer(publicIssuerId: string, type: AnyCredentialType, name?: string): Promise<void> {
    const supported = credentialSupported(type);
    const issuers = await this.get<Issuer[]>(
      `/openid4vc/issuer?publicIssuerId=${encodeURIComponent(publicIssuerId)}`,
    );
    if (issuers.length === 0) {
      await this.post('/openid4vc/issuer', {
        publicIssuerId,
        credentialsSupported: [supported],
        ...(name !== undefined && { display: [{ name }] }),
      });
    } else if (!issuers.some(issuer => issuer.credentialsSupported.some(c => c.id === type.id))) {
      await this.put(`/openid4vc/issuer/${encodeURIComponent(publicIssuerId)}`, {
        action: 'add',
        credentialsSupported: [supported],
      });
    }
  }

  /**
   * A new SD-JWT VC offer with these claims, as the deep link a wallet opens
   * (openid-credential-offer://?credential_offer_uri=…).
   */
  async createSdJwtOffer(type: CredentialType, claims: Record<string, string>): Promise<string> {
    return (await this.createSdJwtOfferSession(type, claims)).link;
  }

  /**
   * A new SD-JWT VC offer with its issuance session, e.g. to revoke the credential later. With
   * `txCodeLength`, the offer needs a numeric transaction code (OID4VCI `tx_code`) of that length,
   * which the issuer gives only to the offer's creator.
   */
  async createSdJwtOfferSession(
    type: CredentialType,
    claims: Record<string, string>,
    options: { txCodeLength?: number } = {},
  ): Promise<CredentialOffer> {
    return this.createOffer([{ type, claims }], options);
  }

  /**
   * A new offer of one or more credentials, of any format the issuer supports. With
   * `txCodeLength`, the offer needs a numeric transaction code (OID4VCI `tx_code`) of that length.
   * The issuer is the tenant's default one, or `issuer`.
   */
  async createOffer(
    credentials: OfferedCredential[],
    options: { txCodeLength?: number; issuer?: NamedIssuer } = {},
  ): Promise<CredentialOffer> {
    const did = await this.issuerDid();
    const publicIssuerId = options.issuer?.publicIssuerId ?? did;
    for (const { type } of credentials) {
      await this.ensureIssuer(publicIssuerId, type, options.issuer?.name);
    }
    const offer = await this.post<OfferResponse>('/openid4vc/issuance-session/offer', {
      publicIssuerId,
      credentials: credentials.map(credential => offeredCredential(did, credential)),
      ...(options.txCodeLength && {
        preAuthorizedCodeFlowConfig: {
          txCode: { input_mode: 'numeric', length: options.txCodeLength },
        },
      }),
    });
    const { id: sessionId, credentialOfferUri, userPin } = offer.issuanceSession;

    return {
      sessionId,
      txCode: userPin,
      link: `openid-credential-offer://?credential_offer_uri=${encodeURIComponent(credentialOfferUri)}`,
    };
  }

  /**
   * The same offer passed by value: the link carries the offer itself (credential_offer=…), which
   * the wallet then does not fetch from the issuer. Fetched from the offer's credential_offer_uri.
   */
  async byValue(offer: CredentialOffer): Promise<string> {
    const uri = new URL(offer.link).searchParams.get('credential_offer_uri');
    if (!uri) {
      throw new Error(`Not a by-reference offer link: ${offer.link}`);
    }
    const payload = await IdentityService.json<unknown>(await this.request.get(uri), `GET ${uri}`);

    return `openid-credential-offer://?credential_offer=${encodeURIComponent(JSON.stringify(payload))}`;
  }

  /** Revokes the credential of the issuance session in its Token Status List (SD-JWT VC). */
  async revokeCredential(issuanceSessionId: string): Promise<void> {
    const response = await this.request.post(
      `${this.baseUrl}/openid4vc/issuance-session/${encodeURIComponent(issuanceSessionId)}/revoke`,
      { headers: await this.headers() },
    );
    if (!response.ok()) {
      throw new Error(`Revoking ${issuanceSessionId} failed: ${response.status()} ${await response.text()}`);
    }
  }

  /** Makes sure the tenant has the verifier. */
  async ensureVerifier(verifierId: string): Promise<void> {
    const verifiers = await this.get<unknown[]>(
      `/openid4vc/verifier?publicVerifierId=${encodeURIComponent(verifierId)}`,
    );
    if (verifiers.length === 0) {
      await this.post('/openid4vc/verifier', { publicVerifierId: verifierId });
    }
  }

  /**
   * A new OpenID4VP request (DCQL, signed by the tenant's DID, answered by direct_post) for an
   * SD-JWT VC of the type, with these claims.
   */
  async createSdJwtPresentationRequest(
    type: CredentialType,
    claims: RequestedClaim[],
  ): Promise<PresentationRequest> {
    return this.createPresentationRequest({ dcql: { credentials: [sdJwtQuery(type.id, type, claims)] } });
  }

  /** A new OpenID4VP request from the tests' verifier, signed by the tenant's DID. */
  async createPresentationRequest(options: PresentationRequestOptions): Promise<PresentationRequest> {
    const did = await this.issuerDid();
    await this.ensureVerifier(PLAYWRIGHT_VERIFIER_ID);
    const response = await this.post<{
      verificationSession: { id: string };
      authorizationRequest: string;
    }>('/openid4vc/verification-session/request', {
      publicVerifierId: PLAYWRIGHT_VERIFIER_ID,
      requestSigner: { method: 'did', did },
      responseMode: options.responseMode ?? 'direct_post',
      ...(options.presentationExchange
        ? { version: 'v1.draft21', presentationExchange: { definition: options.presentationExchange } }
        : { version: 'v1', dcql: { query: options.dcql } }),
    });

    return { sessionId: response.verificationSession.id, link: response.authorizationRequest };
  }

  /**
   * A new DIDComm out-of-band invitation from the tenant, as the didcomm:// link the wallet opens.
   * The label is the name the wallet shows for the connection.
   */
  async createDidCommInvitation(label: string): Promise<DidCommInvitation> {
    const createdAfter = new Date(Date.now() - 1_000);
    const { invitationUrl } = await this.post<{ id: string; invitationUrl: string }>(
      '/connections/create-invitation',
      { label },
    );
    const oob = new URL(invitationUrl).searchParams.get('oob');
    if (!oob) {
      throw new Error(`The invitation has no oob parameter: ${invitationUrl}`);
    }

    return { link: `didcomm://?oob=${oob}`, createdAfter };
  }

  /** Waits for the connection a wallet makes with the invitation, and returns its id. */
  async waitForConnection(invitation: DidCommInvitation, timeout = 30_000): Promise<string> {
    const deadline = Date.now() + timeout;
    for (;;) {
      const connections = await this.get<DidCommConnection[]>('/connections');
      const connection = connections.find(
        c => c.state === 'completed' && new Date(c.createdAt) >= invitation.createdAfter,
      );
      if (connection) {
        return connection.id;
      }
      if (Date.now() >= deadline) {
        throw new Error(`No completed DIDComm connection in ${timeout} ms`);
      }
      await new Promise(resolve => setTimeout(resolve, 1_000));
    }
  }

  /**
   * Sends a DIDComm proof request (AnonCreds) over the connection for these attributes, with no
   * restrictions, so it needs no ledger. Returns the verifier's proof record id.
   */
  async requestDidCommProof(connectionId: string, attributes: string[]): Promise<string> {
    const record = await this.post<{ id: string }>('/proofs/request', {
      connectionId,
      request: {
        format: 'anoncreds-indy',
        name: 'Playwright E2E proof request',
        proofParams: { attributes: attributes.map(name => ({ name })) },
      },
    });

    return record.id;
  }

  /** The verifier's state of a DIDComm proof exchange, e.g. request-sent or abandoned. */
  async didCommProofState(proofId: string): Promise<string> {
    return (await this.get<{ state: string }>(`/proofs/${encodeURIComponent(proofId)}`)).state;
  }

  async verificationSession(sessionId: string): Promise<VerificationSession> {
    return this.get<VerificationSession>(
      `/openid4vc/verification-session/${encodeURIComponent(sessionId)}`,
    );
  }

  /** Waits until the session is verified or failed, and returns it in that state. */
  async waitForVerificationResult(sessionId: string, timeout = 30_000): Promise<VerificationSession> {
    const deadline = Date.now() + timeout;
    for (;;) {
      const session = await this.verificationSession(sessionId);
      if (FINAL_SESSION_STATES.includes(session.state) || Date.now() >= deadline) {
        return session;
      }
      await new Promise(resolve => setTimeout(resolve, 1_000));
    }
  }

  private async get<T>(path: string): Promise<T> {
    return IdentityService.json<T>(
      await this.request.get(this.baseUrl + path, { headers: await this.headers() }),
      `GET ${path}`,
    );
  }

  private async post<T>(path: string, data: unknown): Promise<T> {
    return IdentityService.json<T>(
      await this.request.post(this.baseUrl + path, { headers: await this.headers(), data }),
      `POST ${path}`,
    );
  }

  private async put<T>(path: string, data: unknown): Promise<T> {
    return IdentityService.json<T>(
      await this.request.put(this.baseUrl + path, { headers: await this.headers(), data }),
      `PUT ${path}`,
    );
  }

  private async headers(): Promise<Record<string, string>> {
    if (Date.now() >= this.tokenExpiresAt) {
      await this.refreshToken();
    }

    return { Authorization: `Bearer ${this.token}` };
  }

  private static async json<T>(response: APIResponse, what: string): Promise<T> {
    if (!response.ok()) {
      throw new Error(`${what} failed: ${response.status()} ${await response.text()}`);
    }

    return (await response.json()) as T;
  }
}
