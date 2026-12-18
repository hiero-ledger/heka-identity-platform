import { Server } from 'net'

import { TypedArrayEncoder, X509Certificate } from '@credo-ts/core'
import { MikroORM } from '@mikro-orm/core'
import { PostgreSqlDriver, SchemaGenerator } from '@mikro-orm/postgresql'
import { INestApplication } from '@nestjs/common'
import { ServiceStatus } from '@owf/eudi-tl'
import request from 'supertest'

import { Agent, AGENT_TOKEN } from 'src/common/agent'
import { Role } from 'src/common/auth'
import { MdocIssuerCaService } from 'src/mdoc-issuer-ca'
import { uuid } from 'src/utils/misc'
import { sleep } from 'src/utils/timers'
import { EU_LOTE_SERVICE_TYPE, EU_TL_SERVICE_TYPE, HEKA_LOTE } from 'src/x509-trust'

import { createAuthToken, initializeMikroOrm, startTestApp } from './helpers'

type Service = {
  ServiceInformation: {
    ServiceTypeIdentifier?: string
    ServiceStatus?: string
    ServiceDigitalIdentity?: { X509Certificates?: { val: string }[] }
    ServiceInformationExtensions?: Record<string, unknown>[]
  }
}
const decodePart = (jws: string, index: 0 | 1) =>
  JSON.parse(Buffer.from(jws.split('.')[index], 'base64url').toString('utf8')) as unknown
const decodeHeader = (jws: string) => decodePart(jws, 0) as Record<string, unknown>
const decodePayload = (jws: string) =>
  decodePart(jws, 1) as {
    LoTE: {
      ListAndSchemeInformation: Record<string, unknown>
      TrustedEntitiesList: { TrustedEntityServices: Service[] }[]
    }
  }

/**
 * The scheme trust lists over the real stack: a provisioned tenant IACA shows up in `/trust-list/eaa-providers` as a
 * TS 119 612 `EAA` service tagged `origin: tenant`, the service root shows up in `/trust-list/wrpac-providers` as the
 * access-certificate authority, and the index announces both. Nothing from any upstream list is in either. Each
 * list is a compact JAdES signature (`application/jose`) by a leaf that the service root issued.
 */
describe('Scheme trust lists', () => {
  let ormSchemaGenerator: SchemaGenerator
  let orm: MikroORM<PostgreSqlDriver>
  let nestApp: INestApplication
  let app: Server

  beforeAll(async () => {
    orm = await initializeMikroOrm()
    ormSchemaGenerator = orm.schema
  })

  beforeEach(async () => {
    await ormSchemaGenerator.refresh()
    nestApp = await startTestApp()
    app = nestApp.getHttpServer() as Server
  })

  afterEach(async () => {
    await sleep(5000)
    await nestApp.close()
  })

  afterAll(async () => {
    await ormSchemaGenerator.clear()
    await orm.close(true)
  })

  test('publishes tenant issuer anchors and the service root as EU-typed scheme lists', async () => {
    const agent = nestApp.get<Agent>(AGENT_TOKEN)
    const tenant = await agent.modules.tenants.createTenant({ config: { label: 'issuer tenant' } })
    const tenantAgent = await agent.modules.tenants.getTenantAgent({ tenantId: tenant.id })
    let iacaBase64: string
    try {
      const { iaca } = await nestApp.get(MdocIssuerCaService).ensureIssuer(tenantAgent.context)
      iacaBase64 = iaca.certificateBase64
    } finally {
      await tenantAgent.endSession()
    }

    const index = await request(app).get('/trust-list').expect(200)
    const indexBody = index.body as { lists: { id: string }[] }
    expect(indexBody.lists.map((entry) => entry.id)).toEqual(['eaa-providers', 'wrpac-providers'])

    const eaa = await request(app).get('/trust-list/eaa-providers').expect(200)
    expect(eaa.headers['content-type']).toMatch(/^application\/jose\b/)
    const eaaPayload = decodePayload(eaa.text)
    expect(eaaPayload.LoTE.ListAndSchemeInformation.LoTEType).toBe(HEKA_LOTE.type['eaa-providers'])
    const eaaServices = eaaPayload.LoTE.TrustedEntitiesList.flatMap((entity) => entity.TrustedEntityServices)
    const tenantService = eaaServices.find(
      (service) => service.ServiceInformation.ServiceDigitalIdentity?.X509Certificates?.[0].val === iacaBase64,
    )
    expect(tenantService?.ServiceInformation.ServiceTypeIdentifier).toBe(EU_TL_SERVICE_TYPE.eaa)
    expect(tenantService?.ServiceInformation.ServiceStatus).toBe(ServiceStatus.Granted)
    expect(tenantService?.ServiceInformation.ServiceInformationExtensions?.[0]).toMatchObject({ origin: 'tenant' })

    const authToken = await createAuthToken(uuid(), Role.User)
    const root = await request(app)
      .get('/x509/signers/root-certificate')
      .auth(authToken, { type: 'bearer' })
      .expect(200)
    const rootBase64 = (root.body as { certificateBase64: string }).certificateBase64
    const wrpac = await request(app).get('/trust-list/wrpac-providers').expect(200)
    expect(wrpac.headers['content-type']).toMatch(/^application\/jose\b/)
    const wrpacServices = decodePayload(wrpac.text).LoTE.TrustedEntitiesList.flatMap(
      (entity) => entity.TrustedEntityServices,
    )
    expect(wrpacServices).toHaveLength(1)
    expect(wrpacServices[0].ServiceInformation.ServiceTypeIdentifier).toBe(EU_LOTE_SERVICE_TYPE.wrpacIssuance)
    expect(wrpacServices[0].ServiceInformation.ServiceStatus).toBe(ServiceStatus.Granted)
    expect(wrpacServices[0].ServiceInformation.ServiceDigitalIdentity?.X509Certificates?.[0].val).toBe(rootBase64)
    // the issuer list never carries the service root, the ACA list never carries issuer anchors
    expect(
      eaaServices.some(
        (service) => service.ServiceInformation.ServiceDigitalIdentity?.X509Certificates?.[0].val === rootBase64,
      ),
    ).toBe(false)

    // Both lists are signed by one leaf under the service root: the header names it, and only it, in `x5c`
    for (const jws of [eaa.text, wrpac.text]) {
      const header = decodeHeader(jws)
      expect(header).toEqual({ alg: 'ES256', x5c: [expect.any(String)], iat: expect.any(Number) })
      const leaf = X509Certificate.fromEncodedCertificate((header.x5c as string[])[0])
      // ETSI TS 119 612's trusted list signing usage, by which a wallet tells the list signer apart
      expect(leaf.extendedKeyUsage).toEqual(['0.4.0.2231.3.0'])
      await expect(
        agent.x509.validateCertificateChain({
          certificateChain: [leaf.toString('base64')],
          trustedCertificates: [rootBase64],
        }),
      ).resolves.toHaveLength(2)

      const [encodedHeader, encodedPayload, signature] = jws.split('.')
      const { verified } = await agent.kms.verify({
        key: { publicJwk: leaf.publicJwk.toJson() },
        algorithm: 'ES256',
        data: TypedArrayEncoder.fromUtf8String(`${encodedHeader}.${encodedPayload}`),
        signature: TypedArrayEncoder.fromBase64Url(signature),
      })
      expect(verified).toBe(true)
    }

    await request(app).get('/trust-list/qtsp-providers').expect(404)
  })
})
