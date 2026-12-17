import { Server } from 'net'

import { Agent, Kms, Mdoc, MdocRecord, TypedArrayEncoder, X509ModuleConfig } from '@credo-ts/core'
import { OpenId4VciCredentialFormatProfile } from '@credo-ts/openid4vc'
import { MikroORM } from '@mikro-orm/core'
import { PostgreSqlDriver, SchemaGenerator } from '@mikro-orm/postgresql'
import { INestApplication } from '@nestjs/common'
import request from 'supertest'
import { vi } from 'vitest'

import { Role } from 'src/common/auth'
import { VerifierTrustAnchorService } from 'src/mdoc-issuer-ca'
import { uuid } from 'src/utils/misc'

import { initializeMikroOrm, startTestApp, waitUntil } from './helpers'
import { createAuthToken } from './helpers/jwt'
import { createAgent, TestAgentModulesMap } from './helpers/test-agent'

const MDL_DOCTYPE = 'org.iso.18013.5.1.mDL'
const MDL_NAMESPACE = 'org.iso.18013.5.1'

interface MdocIssuerResponse {
  iaca: { certificateBase64: string }
  dscs: { certificateBase64: string; isCurrent: boolean }[]
}

/**
 * Issues an `mso_mdoc` credential through the service over OID4VCI and checks that a holder on the same
 * Credo version can decode and verify it (and rejects it against an untrusted certificate), then presents it
 * back to the service verifier over OID4VP (DCQL) with selective disclosure. As in a deployment, each issuing
 * wallet provisions its mdoc issuer (`POST /mdoc-issuers`) and the holder trusts that wallet's IACA; the service's
 * verifier trusts it through its trust hook. Issuer, holder and verifier share one Credo copy, so this covers the
 * service's mdoc mapping and the same-version round trip, not wire-format compatibility between Credo releases.
 */
describe('E2E mso_mdoc issuance and presentation', () => {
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
    vi.restoreAllMocks()
    await nestApp?.close()
    await holder?.shutdown()

    await ormSchemaGenerator?.clear()
    await orm?.close(true)
  })

  /**
   * Provisions the wallet's mdoc issuer, lets the holder trust its IACA, and issues an mDL from a new DID of the
   * service to the holder over OID4VCI (not stored yet)
   */
  async function issueMdl(authToken: string) {
    const provisionResponse = await request(app)
      .post('/mdoc-issuers')
      .auth(authToken, { type: 'bearer' })
      .send({})
      .expect(200)
    const mdocIssuer = provisionResponse.body as MdocIssuerResponse
    const iaca = mdocIssuer.iaca.certificateBase64
    const dsc = mdocIssuer.dscs.find((entry) => entry.isCurrent)?.certificateBase64
    // The holder verifies the mdoc against the certificates it trusts when it receives it
    holder.dependencyManager.resolve(X509ModuleConfig).addTrustedCertificate(iaca)

    const postDidResponse = await request(app).post('/dids').auth(authToken, { type: 'bearer' }).send({})
    expect(postDidResponse.statusCode).toBe(201)
    const publicId = postDidResponse.body.id as string

    // Issue
    const issuerResponse = await request(app)
      .post('/openid4vc/issuer')
      .auth(authToken, { type: 'bearer' })
      .send({
        publicIssuerId: publicId,
        credentialsSupported: [{ id: 'mDL', format: OpenId4VciCredentialFormatProfile.MsoMdoc, doctype: MDL_DOCTYPE }],
      })
    expect(issuerResponse.statusCode).toBe(200)

    const offerResponse = await request(app)
      .post('/openid4vc/issuance-session/offer')
      .auth(authToken, { type: 'bearer' })
      .send({
        publicIssuerId: publicId,
        credentials: [
          {
            credentialSupportedId: 'mDL',
            format: OpenId4VciCredentialFormatProfile.MsoMdoc,
            namespaces: {
              [MDL_NAMESPACE]: {
                given_name: 'John',
                family_name: 'Doe',
                // Form input arrives as a string; the service must issue it as a boolean (ISO 18013-5).
                age_over_18: 'true',
              },
            },
          },
        ],
      })
    expect(offerResponse.statusCode).toBe(200)

    const resolvedOffer = await holder.openid4vc.holder.resolveCredentialOffer(offerResponse.body.credentialOffer)
    const tokenResponse = await holder.openid4vc.holder.requestToken({ resolvedCredentialOffer: resolvedOffer })
    const holderKey = await holder.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const holderPublicJwk = Kms.PublicJwk.fromPublicJwk(holderKey.publicJwk)
    const credentialResponse = await holder.openid4vc.holder.requestCredentials({
      resolvedCredentialOffer: resolvedOffer,
      ...tokenResponse,
      credentialBindingResolver: () => ({ method: 'jwk', keys: [holderPublicJwk] }),
    })
    return { postDidResponse, publicId, holderPublicJwk, credentialResponse, iaca, dsc }
  }

  test('issue mso_mdoc over OID4VCI, verify it on the holder and present it over OID4VP DCQL', async () => {
    const authToken = await createAuthToken(uuid(), Role.Admin)
    const { postDidResponse, publicId, holderPublicJwk, credentialResponse, iaca, dsc } = await issueMdl(authToken)

    // The issuer exists: the same values return it, another value is refused, and the issuer stays as it was
    await request(app)
      .post('/mdoc-issuers')
      .auth(authToken, { type: 'bearer' })
      .send({ profile: 'mdl', docType: MDL_DOCTYPE })
      .expect(200)
    const changed = await request(app)
      .post('/mdoc-issuers')
      .auth(authToken, { type: 'bearer' })
      .send({ profile: 'eudi-eaa' })
      .expect(409)
    expect(changed.body.message).toMatch(/an issuer can't be changed: its profile is 'mdl-us'/)
    const unchanged = await request(app).get('/mdoc-issuers/iaca').auth(authToken, { type: 'bearer' }).expect(200)
    expect(unchanged.body).toMatchObject({ certificateBase64: iaca, profile: 'mdl-us' })

    expect(credentialResponse.credentials).toHaveLength(1)
    const record = credentialResponse.credentials[0].record
    expect(record).toBeInstanceOf(MdocRecord)
    const mdocRecord = record as MdocRecord

    // Decode the wire format again from scratch and verify the issuer signature and certificate chain.
    const mdoc = Mdoc.fromBase64Url(mdocRecord.firstCredential.base64Url)
    expect(mdoc.docType).toBe(MDL_DOCTYPE)
    expect(mdoc.issuerSignedNamespaces).toEqual({
      [MDL_NAMESPACE]: { given_name: 'John', family_name: 'Doe', age_over_18: true },
    })
    expect(mdoc.deviceKey.fingerprint).toBe(holderPublicJwk.fingerprint)
    // Signed with the wallet's current document signer certificate, which its IACA issued
    expect(TypedArrayEncoder.toBase64(mdoc.signingCertificate)).toBe(dsc)
    expect(mdoc.validityInfo.validUntil.getTime()).toBeGreaterThan(Date.now())

    await expect(holder.mdoc.verify(mdoc, { trustedCertificates: [iaca] })).resolves.toEqual({ isValid: true })

    // The same mdoc must be rejected when only an unrelated certificate is trusted.
    const untrustedKey = await holder.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const untrustedCertificate = await holder.x509.createCertificate({
      authorityKey: Kms.PublicJwk.fromPublicJwk(untrustedKey.publicJwk),
      issuer: 'CN=Untrusted mDL issuer',
    })
    await expect(
      holder.mdoc.verify(mdoc, { trustedCertificates: [untrustedCertificate.toString('base64')] }),
    ).resolves.toMatchObject({ isValid: false })

    await holder.mdoc.store({ record: mdocRecord })

    // Present. The service holds no static trust list, so the IACA can only come from its trust hook.
    const trustHook = vi.spyOn(nestApp.get(VerifierTrustAnchorService), 'getTrustedIssuersForVerification')
    const verifierResponse = await request(app)
      .post('/openid4vc/verifier')
      .auth(authToken, { type: 'bearer' })
      .send({ publicVerifierId: publicId })
    expect(verifierResponse.statusCode).toBe(200)

    const presentationRequestResponse = await request(app)
      .post('/openid4vc/verification-session/request')
      .auth(authToken, { type: 'bearer' })
      .send({
        publicVerifierId: publicId,
        requestSigner: { method: 'did', did: postDidResponse.body.authentication[0] },
        dcql: {
          query: {
            credentials: [
              {
                id: 'mdl',
                format: OpenId4VciCredentialFormatProfile.MsoMdoc,
                meta: { doctype_value: MDL_DOCTYPE },
                claims: [{ path: [MDL_NAMESPACE, 'given_name'] }, { path: [MDL_NAMESPACE, 'age_over_18'] }],
              },
            ],
          },
        },
      })
    expect(presentationRequestResponse.statusCode).toBe(200)

    const resolvedRequest = await holder.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(
      presentationRequestResponse.body.authorizationRequest,
    )
    expect(resolvedRequest.dcql?.queryResult.can_be_satisfied).toBe(true)

    const acceptResult = await holder.openid4vc.holder.acceptOpenId4VpAuthorizationRequest({
      authorizationRequestPayload: resolvedRequest.authorizationRequestPayload,
      dcql: {
        credentials: holder.openid4vc.holder.selectCredentialsForDcqlRequest(resolvedRequest.dcql!.queryResult),
      },
    })
    expect(acceptResult.serverResponse?.status).toBe(200)

    const sessionId = presentationRequestResponse.body.verificationSession.id as string
    let sessionResponse!: request.Response
    await waitUntil(
      async () => {
        sessionResponse = await request(app)
          .get(`/openid4vc/verification-session/${sessionId}`)
          .auth(authToken, { type: 'bearer' })
        return sessionResponse.statusCode === 200 && sessionResponse.body.state === 'ResponseVerified'
      },
      { message: 'Verification session did not reach ResponseVerified' },
    )

    // Only the requested elements are disclosed.
    expect(sessionResponse.body.sharedAttributes).toEqual({ given_name: 'John', age_over_18: true })
    expect(sessionResponse.body.presentedCredentials).toEqual([
      { credentialQueryId: 'mdl', format: 'mso_mdoc', docType: MDL_DOCTYPE },
    ])

    // Credo's OpenID4VP verifier asked the hook about the presented mdoc, and the hook answered with the IACA
    const presentedMdocCall = trustHook.mock.calls.findIndex(
      ([, { signer, verification }]) => signer.method === 'x509' && verification.type === 'openId4VpCredential',
    )
    expect(presentedMdocCall).not.toBe(-1)
    await expect(trustHook.mock.results[presentedMdocCall].value).resolves.toEqual({
      trustedIssuers: expect.arrayContaining([{ method: 'x509', issuance: [iaca] }]),
    })
    trustHook.mockRestore()
  })

  // The body the web UI sends for an mdoc request (`buildMsoMdocPresentationRequest`): the doctype and
  // `[namespace, element]` claims with `intent_to_retain: false`, and neither `version` nor `responseMode`
  test('present an mDL with the DCQL request the web UI builds', async () => {
    // A new organization's wallet: the Administration wallet holds one main DID, created by the test above
    const authToken = await createAuthToken(uuid(), Role.OrgAdmin, uuid())
    const { publicId, credentialResponse } = await issueMdl(authToken)
    await holder.mdoc.store({ record: credentialResponse.credentials[0].record as MdocRecord })

    await request(app)
      .post('/openid4vc/verifier')
      .auth(authToken, { type: 'bearer' })
      .send({ publicVerifierId: publicId })
      .expect(200)

    const dcqlQuery = {
      credentials: [
        {
          id: 'requested-credential',
          format: 'mso_mdoc',
          meta: { doctype_value: MDL_DOCTYPE },
          claims: [
            { path: [MDL_NAMESPACE, 'family_name'], intent_to_retain: false },
            { path: [MDL_NAMESPACE, 'age_over_18'], intent_to_retain: false },
          ],
        },
      ],
    }
    const response = await request(app)
      .post('/openid4vc/verification-session/request')
      .auth(authToken, { type: 'bearer' })
      .send({
        publicVerifierId: publicId,
        requestSigner: { method: 'did', did: publicId },
        dcql: { query: dcqlQuery },
      })
    expect(response.statusCode).toBe(200)

    // OID4VP 1.0 (the client_id prefix) with Credo's default response mode for a QR / deep-link request
    const jwt = response.body.verificationSession.authorizationRequestJwt as string
    const requestPayload = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString()) as Record<string, unknown>
    expect(requestPayload).toMatchObject({
      client_id: `decentralized_identifier:${publicId}`,
      response_mode: 'direct_post.jwt',
      dcql_query: dcqlQuery,
    })
    expect(requestPayload.presentation_definition).toBeUndefined()

    const resolvedRequest = await holder.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(
      response.body.authorizationRequest,
    )
    expect(resolvedRequest.dcql?.queryResult.can_be_satisfied).toBe(true)

    const acceptResult = await holder.openid4vc.holder.acceptOpenId4VpAuthorizationRequest({
      authorizationRequestPayload: resolvedRequest.authorizationRequestPayload,
      dcql: {
        credentials: holder.openid4vc.holder.selectCredentialsForDcqlRequest(resolvedRequest.dcql!.queryResult),
      },
    })
    expect(acceptResult.serverResponse?.status).toBe(200)

    const sessionId = response.body.verificationSession.id as string
    let sessionResponse!: request.Response
    await waitUntil(
      async () => {
        sessionResponse = await request(app)
          .get(`/openid4vc/verification-session/${sessionId}`)
          .auth(authToken, { type: 'bearer' })
        return sessionResponse.statusCode === 200 && sessionResponse.body.state === 'ResponseVerified'
      },
      { message: 'Verification session did not reach ResponseVerified' },
    )
    // Only the requested elements are disclosed (the mDL also holds given_name)
    expect(sessionResponse.body.sharedAttributes).toEqual({ family_name: 'Doe', age_over_18: true })
  })
})
