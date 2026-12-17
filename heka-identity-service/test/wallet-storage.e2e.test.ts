import { Server } from 'net'

import { MikroORM } from '@mikro-orm/core'
import { PostgreSqlDriver, SchemaGenerator } from '@mikro-orm/postgresql'
import { INestApplication } from '@nestjs/common'
import pg from 'pg'
import request from 'supertest'

import { Role } from 'src/common/auth'
import { Wallet } from 'src/common/entities'
import { uuid } from 'src/utils/misc'

import { testDbHost, testDbPassword, testDbPort, testDbUser } from './config/db'
import { initializeMikroOrm, startTestApp } from './helpers'
import { createAuthToken } from './helpers/jwt'

async function query<Row>(database: string, sql: string): Promise<Row[]> {
  const client = new pg.Client({
    host: testDbHost,
    port: testDbPort,
    user: testDbUser,
    password: testDbPassword,
    database,
  })
  await client.connect()
  try {
    return (await client.query(sql)).rows as Row[]
  } finally {
    await client.end()
  }
}

describe('E2E wallet storage', () => {
  // The root Askar store of the app, which is also the name of its database
  const storeId = `tenant-${uuid()}`

  let ormSchemaGenerator: SchemaGenerator
  let orm: MikroORM<PostgreSqlDriver>

  let nestApp: INestApplication
  let app: Server

  beforeAll(async () => {
    orm = await initializeMikroOrm()
    ormSchemaGenerator = orm.schema
    await ormSchemaGenerator.refresh()

    nestApp = await startTestApp({ storeId })
    app = nestApp.getHttpServer() as Server
  })

  afterAll(async () => {
    await nestApp.close()
    await ormSchemaGenerator.clear()
    await orm.close(true)
  })

  const databaseNames = async () =>
    (await query<{ datname: string }>('postgres', 'SELECT datname FROM pg_database ORDER BY datname')).map(
      (row) => row.datname,
    )

  test('new wallets are profiles in the root store database, not databases of their own', async () => {
    const orgId = uuid()
    const tokens = await Promise.all([
      createAuthToken(uuid(), Role.User),
      createAuthToken(uuid(), Role.User),
      createAuthToken(uuid(), Role.Admin),
      createAuthToken(uuid(), Role.OrgAdmin, orgId),
      createAuthToken(uuid(), Role.Issuer, orgId),
    ])
    const walletsBefore = await orm.em.fork().count(Wallet, {})
    const databasesBefore = await databaseNames()

    // The first authenticated request of each creates its wallet
    for (const token of tokens) {
      const response = await request(app).get('/dids').query({ own: true }).auth(token, { type: 'bearer' })
      expect(response.status).toBe(200)
    }
    // ...which stores and reads data
    const created = await request(app).post('/dids').auth(tokens[0], { type: 'bearer' })
    expect(created.status).toBe(201)
    const ownDids = await request(app).get('/dids').query({ own: true }).auth(tokens[0], { type: 'bearer' })
    expect(ownDids.body).toEqual([expect.objectContaining({ id: (created.body as { id: string }).id })])
    // ...of its own: another user's wallet doesn't see it
    const otherDids = await request(app).get('/dids').query({ own: true }).auth(tokens[1], { type: 'bearer' })
    expect(otherDids.body).toEqual([])

    expect(await databaseNames()).toEqual(databasesBefore)

    const wallets = await orm.em.fork().find(Wallet, {})
    expect(wallets).toHaveLength(walletsBefore + tokens.length)
    // Askar keeps its tables in a schema named after the database user, which is first on the search path
    const profiles = (await query<{ name: string }>(storeId, 'SELECT name FROM profiles')).map((row) => row.name)
    expect(profiles).toEqual(expect.arrayContaining(wallets.map(({ tenantId }) => `tenant-${tenantId}`)))
  })
})
