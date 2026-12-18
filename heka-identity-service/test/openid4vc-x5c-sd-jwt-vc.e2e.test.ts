import { Server } from 'net'

import { Agent, KeyDidCreateOptions, Kms, SdJwtVcRecord, X509Certificate, X509ModuleConfig } from '@credo-ts/core'
import { MikroORM } from '@mikro-orm/core'
import { PostgreSqlDriver, SchemaGenerator } from '@mikro-orm/postgresql'
import { INestApplication } from '@nestjs/common'
import request from 'supertest'

import { DidKeyRegistrar } from 'common/did-registrar/methods'
import { Agent as ServiceAgent, AGENT_TOKEN } from 'src/common/agent'
import { Role } from 'src/common/auth'
import { Wallet } from 'src/common/entities'
import { getOrganizationWalletId } from 'src/utils/auth'
import { uuid } from 'src/utils/misc'
import { sleep } from 'src/utils/timers'

import { initializeMikroOrm, startTestApp, waitUntil } from './helpers'
import { createAuthToken } from './helpers/jwt'
import { createAgent, TestAgentModulesMap } from './helpers/test-agent'

const VCT = 'https://example.com/x5c-vct'
const CONFIGURATION_ID = 'X5cSdJwtVc'

const decodePart = (jwt: string, index: 0 | 1) =>
  JSON.parse(Buffer.from(jwt.split('.')[index], 'base64url').toString()) as unknown

type LoteService = {
  ServiceInformation: {
    ServiceName: { value: string }[]
    ServiceDigitalIdentity: { X509Certificates: { val: string }[] }
  }
}
/** The certificates the scheme list publishes for the SD-JWT VC issuer `credentialIssuer`. */
const issuerAnchorsIn = (schemeList: string, credentialIssuer: string): string[] =>
  (
    decodePart(schemeList, 1) as { LoTE: { TrustedEntitiesList: { TrustedEntityServices: LoteService[] }[] } }
  ).LoTE.TrustedEntitiesList.flatMap((entity) => entity.TrustedEntityServices)
    .filter((service) => service.ServiceInformation.ServiceName[0].value === `SD-JWT VC issuer (${credentialIssuer})`)
    .flatMap((service) => service.ServiceInformation.ServiceDigitalIdentity.X509Certificates.map(({ val }) => val))

/**
 * An SD-JWT VC signed with the X.509 certificate of the OpenID4VCI issuer (`issuerMode: "x5c"`), over the real stack:
 * issued to a holder that trusts the service root, verified there, presented over OpenID4VP to a verifier of the
 * service (whose request is signed with its X.509 request signer) and reported verified; once the issuer revokes it,
 * a new presentation is rejected. The holder learns the root from `GET /x509/signers/root-certificate` and trusts it
 * through its own agent configuration, as a wallet does through its trust anchors.
 *
 * The holder fetches the token status list from `APP_ENDPOINT`, so `APP_ENDPOINT` must point at `EXPRESS_PORT` (as in
 * CI).
 */
describe('E2E SD-JWT VC with an x5c issuer: issuance, verification and revocation', () => {
  let ormSchemaGenerator: SchemaGenerator
  let orm: MikroORM<PostgreSqlDriver>
  let nestApp: INestApplication
  let app: Server
  let holder: Agent<TestAgentModulesMap>

  beforeAll(async () => {
    orm = await initializeMikroOrm()
    ormSchemaGenerator = orm.schema
    await ormSchemaGenerator.refresh()

    holder = createAgent()
    await holder.initialize()

    nestApp = await startTestApp()
    app = nestApp.getHttpServer() as Server
  })

  afterAll(async () => {
    await sleep(2000)
    await nestApp?.close()
    await holder?.shutdown()
    await ormSchemaGenerator?.clear()
    await orm?.close(true)
  })

  /** A wallet DID with an OID4VC issuer of one `vc+sd-jwt` configuration. */
  async function createIssuer(authToken: string): Promise<string> {
    const postDidResponse = await request(app).post('/dids').auth(authToken, { type: 'bearer' }).send({}).expect(201)
    const publicIssuerId = postDidResponse.body.id as string
    await request(app)
      .post('/openid4vc/issuer')
      .auth(authToken, { type: 'bearer' })
      .send({
        publicIssuerId,
        credentialsSupported: [
          {
            id: CONFIGURATION_ID,
            format: 'vc+sd-jwt',
            vct: VCT,
            proof_types_supported: {
              jwt: { proof_signing_alg_values_supported: [Kms.KnownJwaSignatureAlgorithms.EdDSA] },
            },
          },
        ],
      })
      .expect(200)
    return publicIssuerId
  }

  async function acceptOffer(credentialOffer: string) {
    const holderKey = await holder.kms.createKey({ type: { kty: 'OKP', crv: 'Ed25519' } })
    const holderDid = await holder.dids.create<KeyDidCreateOptions>({
      method: DidKeyRegistrar.method,
      options: { keyId: holderKey.keyId },
    })
    if (holderDid.didState.state !== 'finished' || !holderDid.didState.didDocument) throw new Error('no holder did')
    const holderDidUrl = holderDid.didState.didDocument.verificationMethod![0].id

    const resolvedOffer = await holder.openid4vc.holder.resolveCredentialOffer(credentialOffer)
    const tokenResponse = await holder.openid4vc.holder.requestToken({ resolvedCredentialOffer: resolvedOffer })
    const requested = await holder.openid4vc.holder.requestCredentials({
      resolvedCredentialOffer: resolvedOffer,
      credentialBindingResolver: () => ({ method: 'did', didUrls: [holderDidUrl] }),
      accessToken: tokenResponse.accessToken,
      cNonce: tokenResponse.cNonce,
    })
    const record = requested.credentials[0].record as SdJwtVcRecord
    await holder.sdJwtVc.store({ record })
    return { credential: record.firstCredential, credentialIssuer: resolvedOffer.metadata.credentialIssuer }
  }

  /**
   * Present the stored SD-JWT VC to a verifier of the service in a wallet of its own, over OID4VP (DCQL), with a
   * request signed by the verifier's X.509 request signer. Returns the final state of the verification session.
   */
  async function presentToVerifier() {
    const authToken = await createAuthToken(uuid(), Role.Verifier, uuid())
    const publicVerifierId = `x509-verifier-${uuid()}`
    await request(app).post('/x509/signers').auth(authToken, { type: 'bearer' }).send({}).expect(200)
    await request(app)
      .post('/openid4vc/verifier')
      .auth(authToken, { type: 'bearer' })
      .send({ publicVerifierId })
      .expect(200)

    const response = await request(app)
      .post('/openid4vc/verification-session/request')
      .auth(authToken, { type: 'bearer' })
      .send({
        publicVerifierId,
        requestSigner: { method: 'x5c' },
        dcql: {
          query: {
            credentials: [
              {
                id: 'credential_1',
                format: 'dc+sd-jwt',
                meta: { vct_values: [VCT] },
                claims: [{ path: ['given_name'] }],
              },
            ],
          },
        },
      })
      .expect(200)
    const sessionId = response.body.verificationSession.id as string

    const resolvedRequest = await holder.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(
      response.body.authorizationRequest,
    )
    expect(resolvedRequest.verifier.clientIdPrefix).toBe('x509_hash')
    const accepted = await holder.openid4vc.holder.acceptOpenId4VpAuthorizationRequest({
      authorizationRequestPayload: resolvedRequest.authorizationRequestPayload,
      dcql: { credentials: holder.openid4vc.holder.selectCredentialsForDcqlRequest(resolvedRequest.dcql!.queryResult) },
    })

    let session!: request.Response
    await waitUntil(
      async () => {
        session = await request(app)
          .get(`/openid4vc/verification-session/${sessionId}`)
          .auth(authToken, { type: 'bearer' })
        return session.body.state === 'ResponseVerified' || session.body.state === 'Error'
      },
      { message: 'Verification session did not finish' },
    )
    return { serverStatus: accepted.serverResponse?.status, session: session.body as Record<string, unknown> }
  }

  test('an x5c SD-JWT VC carries the issuer leaf, verifies on the holder and at the verifier, and stops verifying once revoked', async () => {
    const issuerAuthToken = await createAuthToken(uuid(), Role.OrgAdmin, uuid())
    const publicIssuerId = await createIssuer(issuerAuthToken)

    // No `issuer` object: the credential is signed with the issuer's certificate, not a DID
    const offerResponse = await request(app)
      .post('/openid4vc/issuance-session/offer')
      .auth(issuerAuthToken, { type: 'bearer' })
      .send({
        publicIssuerId,
        credentials: [
          {
            credentialSupportedId: CONFIGURATION_ID,
            format: 'vc+sd-jwt',
            issuerMode: 'x5c',
            payload: { given_name: 'Ada', family_name: 'Lovelace' },
            disclosureFrame: { _sd: ['family_name'] },
          },
        ],
      })
      .expect(200)
    const issuanceSessionId = offerResponse.body.issuanceSession.id as string
    expect(offerResponse.body.issuanceSession).toMatchObject({ revocable: true, revoked: false })

    // The holder trusts the service root, as published by the service
    const root = await request(app)
      .get('/x509/signers/root-certificate')
      .auth(issuerAuthToken, { type: 'bearer' })
      .expect(200)
    const rootCertificate = root.body.certificateBase64 as string
    holder.dependencyManager.resolve(X509ModuleConfig).addTrustedCertificate(rootCertificate)

    const { credential, credentialIssuer } = await acceptOffer(offerResponse.body.credentialOffer as string)

    // `x5c` holds the issuer's leaf only: the root is the holder's trust anchor, never part of the chain
    const x5c = (decodePart(credential.compact, 0) as { x5c: string[] }).x5c
    expect(x5c).toHaveLength(1)
    expect(x5c[0]).not.toBe(rootCertificate)
    const leaf = X509Certificate.fromEncodedCertificate(x5c[0])
    await expect(
      holder.x509.validateCertificateChain({ certificateChain: x5c, trustedCertificates: [rootCertificate] }),
    ).resolves.toHaveLength(2)
    // `iss` is the issuer's credential issuer identifier, which its leaf carries as SAN URI
    expect(credential.payload).toMatchObject({ iss: credentialIssuer.credential_issuer, vct: VCT, given_name: 'Ada' })
    expect(leaf.sanUriNames).toContain(credentialIssuer.credential_issuer)
    // Only the list signer carries the trusted list signing usage: this leaf can't pass as one
    expect(leaf.extendedKeyUsage).not.toContain('0.4.0.2231.3.0')
    // The scheme list publishes the same leaf as this issuer's anchor
    const eaaProviders = await request(app).get('/trust-list/eaa-providers').expect(200)
    expect(issuerAnchorsIn(eaaProviders.text, credentialIssuer.credential_issuer)).toEqual([x5c[0]])

    expect(await holder.sdJwtVc.verify({ compactSdJwtVc: credential.compact })).toMatchObject({ isValid: true })

    const presented = await presentToVerifier()
    expect(presented.serverStatus).toBe(200)
    expect(presented.session).toMatchObject({
      state: 'ResponseVerified',
      // `family_name` is selectively disclosable and was not requested
      sharedAttributes: { given_name: 'Ada' },
      presentedCredentials: [
        {
          credentialQueryId: 'credential_1',
          format: 'dc+sd-jwt',
          issuer: credentialIssuer.credential_issuer,
          vct: VCT,
        },
      ],
    })
    expect(presented.session.sharedAttributes).not.toHaveProperty('family_name')

    // Revocation goes through the issuance session; the session reports it
    await request(app)
      .post(`/openid4vc/issuance-session/${issuanceSessionId}/revoke`)
      .auth(issuerAuthToken, { type: 'bearer' })
      .expect(200)
    const issuanceSession = await request(app)
      .get(`/openid4vc/issuance-session/${issuanceSessionId}`)
      .auth(issuerAuthToken, { type: 'bearer' })
      .expect(200)
    expect(issuanceSession.body).toMatchObject({ revocable: true, revoked: true })

    const reverified = await holder.sdJwtVc.verify({ compactSdJwtVc: credential.compact })
    expect(reverified.isValid ? undefined : reverified.error.message).toBe('Status is not valid')

    // The verifier rejects a new presentation and says why
    const rejected = await presentToVerifier()
    expect(rejected.serverStatus).not.toBe(200)
    expect(rejected.session.state).toBe('Error')
    expect(rejected.session.errorMessage).toMatch(/Status is not valid/)
  })

  test('a credential request fails when the issuer key pinned at offer time is gone', async () => {
    const orgId = uuid()
    const issuerAuthToken = await createAuthToken(uuid(), Role.OrgAdmin, orgId)
    const publicIssuerId = await createIssuer(issuerAuthToken)
    const offerResponse = await request(app)
      .post('/openid4vc/issuance-session/offer')
      .auth(issuerAuthToken, { type: 'bearer' })
      .send({
        publicIssuerId,
        credentials: [
          {
            credentialSupportedId: CONFIGURATION_ID,
            format: 'vc+sd-jwt',
            issuerMode: 'x5c',
            payload: { given_name: 'Ada' },
          },
        ],
      })
      .expect(200)
    const { issuerSigner } = offerResponse.body.issuanceSession.issuanceMetadata.credentials[0] as {
      issuerSigner: { keyId: string }
    }

    // The key leaves the issuer wallet's store between the offer and the credential request
    const { tenantId } = await orm.em.fork().findOneOrFail(Wallet, { id: getOrganizationWalletId(orgId) })
    await nestApp
      .get<ServiceAgent>(AGENT_TOKEN)
      .modules.tenants.withTenantAgent({ tenantId }, (tenantAgent) =>
        tenantAgent.kms.deleteKey({ keyId: issuerSigner.keyId }),
      )

    // No credential under another key: the holder gets a server error (Credo's key store reports the missing key)
    await expect(acceptOffer(offerResponse.body.credentialOffer as string)).rejects.toThrow(
      /Error retrieving credentials/,
    )
  })
})
