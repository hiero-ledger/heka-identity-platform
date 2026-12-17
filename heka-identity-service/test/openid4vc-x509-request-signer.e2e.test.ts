import { createHash } from 'crypto'
import { Server } from 'net'

import { Agent, Kms, X509Certificate, X509ModuleConfig } from '@credo-ts/core'
import { MikroORM } from '@mikro-orm/core'
import { PostgreSqlDriver, SchemaGenerator } from '@mikro-orm/postgresql'
import { INestApplication } from '@nestjs/common'
import request from 'supertest'

import { Agent as ServiceAgent, AGENT_TOKEN } from 'src/common/agent'
import { Role } from 'src/common/auth'
import { uuid } from 'src/utils/misc'
import { sleep } from 'src/utils/timers'

import { initializeMikroOrm, startTestApp } from './helpers'
import { createAuthToken } from './helpers/jwt'
import { createAgent, TestAgentModulesMap } from './helpers/test-agent'

const decodePart = (jwt: string, index: 0 | 1) =>
  JSON.parse(Buffer.from(jwt.split('.')[index], 'base64url').toString()) as Record<string, unknown>

interface SignerResponse {
  id: string
  clientIdPrefix: string
  certificateBase64: string
  isDefault: boolean
}

/**
 * OpenID4VP requests signed with a verifier's X.509 request signer (`requestSigner: { method: "x5c" }`), over the real
 * stack: the request carries the signer certificate in `x5c` and a client id of its prefix, and a holder resolves it
 * only when it trusts the service root, which issued the certificate. The holders learn the root from
 * `GET /x509/signers/root-certificate` and trust it through their own agent configuration.
 */
describe('E2E OpenID4VP requests signed with an X.509 request signer', () => {
  let ormSchemaGenerator: SchemaGenerator
  let orm: MikroORM<PostgreSqlDriver>
  let nestApp: INestApplication
  let app: Server
  let holder: Agent<TestAgentModulesMap>
  let holderTrustingNothing: Agent<TestAgentModulesMap>

  beforeAll(async () => {
    orm = await initializeMikroOrm()
    ormSchemaGenerator = orm.schema
    await ormSchemaGenerator.refresh()

    holder = createAgent()
    await holder.initialize()
    holderTrustingNothing = createAgent()
    await holderTrustingNothing.initialize()

    nestApp = await startTestApp()
    app = nestApp.getHttpServer() as Server
  })

  afterAll(async () => {
    await sleep(2000)
    await nestApp?.close()
    await holder?.shutdown()
    await holderTrustingNothing?.shutdown()
    await ormSchemaGenerator?.clear()
    await orm?.close(true)
  })

  /** A verifier wallet with an OID4VC verifier; the request signer is provisioned by the test. */
  async function createVerifier() {
    const authToken = await createAuthToken(uuid(), Role.Verifier, uuid())
    const publicVerifierId = `x509-verifier-${uuid()}`
    await request(app)
      .post('/openid4vc/verifier')
      .auth(authToken, { type: 'bearer' })
      .send({ publicVerifierId })
      .expect(200)
    return { authToken, publicVerifierId }
  }

  const provisionSigner = async (authToken: string, body: Record<string, unknown> = {}) =>
    (await request(app).post('/x509/signers').auth(authToken, { type: 'bearer' }).send(body).expect(200))
      .body as SignerResponse

  const createRequest = (authToken: string, publicVerifierId: string, requestSigner: Record<string, unknown>) =>
    request(app)
      .post('/openid4vc/verification-session/request')
      .auth(authToken, { type: 'bearer' })
      .send({
        publicVerifierId,
        requestSigner,
        dcql: {
          query: {
            credentials: [
              { id: 'credential_1', format: 'dc+sd-jwt', meta: { vct_values: ['https://example.com/vct'] } },
            ],
          },
        },
      })

  /** The holder trusts the service root, as published by the service. */
  async function trustServiceRoot(authToken: string): Promise<void> {
    const root = await request(app)
      .get('/x509/signers/root-certificate')
      .auth(authToken, { type: 'bearer' })
      .expect(200)
    holder.dependencyManager.resolve(X509ModuleConfig).addTrustedCertificate(root.body.certificateBase64 as string)
  }

  test('x509_hash: the client id is the hash of the signer certificate, and only a holder that trusts the service root accepts the request', async () => {
    const { authToken, publicVerifierId } = await createVerifier()
    const signer = await provisionSigner(authToken)
    expect(signer).toMatchObject({ clientIdPrefix: 'x509_hash', isDefault: true })

    const response = await createRequest(authToken, publicVerifierId, { method: 'x5c' }).expect(200)
    const jwt = response.body.verificationSession.authorizationRequestJwt as string
    // The request names the signer certificate alone: the holder must trust the root that issued it
    expect(decodePart(jwt, 0)).toMatchObject({ alg: 'ES256', x5c: [signer.certificateBase64] })
    const certificateHash = createHash('sha256')
      .update(Buffer.from(signer.certificateBase64, 'base64'))
      .digest('base64url')
    expect(decodePart(jwt, 1).client_id).toBe(`x509_hash:${certificateHash}`)

    const authorizationRequest = response.body.authorizationRequest as string
    await expect(
      holderTrustingNothing.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(authorizationRequest),
    ).rejects.toThrow(/trustedCertificates is required/)

    await trustServiceRoot(authToken)
    const resolved = await holder.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(authorizationRequest)
    expect(resolved.verifier).toEqual({
      clientIdPrefix: 'x509_hash',
      effectiveClientId: `x509_hash:${certificateHash}`,
    })
    expect(resolved.signedAuthorizationRequest?.signer).toMatchObject({
      method: 'x5c',
      x5c: [signer.certificateBase64],
    })

    // A holder that trusts another root refuses it too
    const otherRootKey = await holder.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const otherRoot = await holder.x509.createCertificate({
      authorityKey: Kms.PublicJwk.fromPublicJwk(otherRootKey.publicJwk),
      issuer: 'CN=Another root',
    })
    await expect(
      holder.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(authorizationRequest, {
        trustedCertificates: [otherRoot.toString('base64')],
      }),
    ).rejects.toThrow(/No trusted certificate was found while validating the X.509 chain/)
  })

  test('x509_san_dns: the signer certificate names the host of the service, which the holder checks against the response URI', async () => {
    const { authToken, publicVerifierId } = await createVerifier()
    const signer = await provisionSigner(authToken, { clientIdPrefix: 'x509_san_dns' })
    // The test app's public OID4VC URL is on `localhost`
    expect(X509Certificate.fromEncodedCertificate(signer.certificateBase64).sanDnsNames).toEqual(['localhost'])
    await trustServiceRoot(authToken)

    const response = await createRequest(authToken, publicVerifierId, {
      method: 'x5c',
      clientIdPrefix: 'x509_san_dns',
    }).expect(200)
    const payload = decodePart(response.body.verificationSession.authorizationRequestJwt as string, 1)
    expect(payload.client_id).toBe('x509_san_dns:localhost')
    expect(new URL(payload.response_uri as string).hostname).toBe('localhost')

    const resolved = await holder.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(
      response.body.authorizationRequest as string,
    )
    expect(resolved.verifier).toEqual({ clientIdPrefix: 'x509_san_dns', effectiveClientId: 'x509_san_dns:localhost' })
  })

  // A signer keeps the host it was issued for. The public URL changing (another tunnel, a new domain) is simulated
  // by issuing the signer while the configuration names another host.
  test('an x509_san_dns signer issued for another host cannot sign requests until it is rotated', async () => {
    const { authToken, publicVerifierId } = await createVerifier()
    const agencyConfig = nestApp.get<ServiceAgent>(AGENT_TOKEN).agencyConfig
    const verificationEndpoint = agencyConfig.oidConfig.verificationEndpoint
    agencyConfig.oidConfig.verificationEndpoint = 'https://old-tunnel.example/oid4vp'
    let signer: SignerResponse
    try {
      signer = await provisionSigner(authToken, { clientIdPrefix: 'x509_san_dns' })
    } finally {
      agencyConfig.oidConfig.verificationEndpoint = verificationEndpoint
    }
    const sanDnsRequest = () =>
      createRequest(authToken, publicVerifierId, { method: 'x5c', clientIdPrefix: 'x509_san_dns' })

    // Credo refuses to create the request: the host it is created for is not in the certificate
    const refused = await sanDnsRequest()
    expect(refused.status).toBeGreaterThanOrEqual(400)
    expect(refused.body.message).toMatch(/does not match a SAN DNS name in the x5c certificate/)

    await request(app)
      .post(`/x509/signers/${signer.id}/rotate`)
      .auth(authToken, { type: 'bearer' })
      .send({})
      .expect(200)
    await sanDnsRequest().expect(200)
  })
})
