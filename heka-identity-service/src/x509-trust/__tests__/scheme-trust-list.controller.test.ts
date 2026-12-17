import { createMock } from '@golevelup/ts-vitest'
import { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import request from 'supertest'

import { Logger } from 'common/logger'

import { SchemeTrustListController } from '../scheme-trust-list.controller'
import { SchemeTrustListService } from '../scheme-trust-list.service'

describe('SchemeTrustListController over HTTP', () => {
  const LIST = 'eyJhbGciOiJFUzI1NiJ9.eyJMb1RFIjp7fX0.c2ln'
  let app: INestApplication
  let service: SchemeTrustListService

  beforeAll(async () => {
    service = createMock<SchemeTrustListService>()
    const moduleRef = await Test.createTestingModule({
      controllers: [SchemeTrustListController],
      providers: [
        { provide: SchemeTrustListService, useValue: service },
        { provide: 'SchemeTrustListControllerLogger', useValue: createMock<Logger>() },
      ],
    }).compile()
    app = moduleRef.createNestApplication({ logger: false })
    await app.init()
  })

  afterAll(async () => {
    await app.close()
  })

  test('a list is served as application/jose, the media type of a compact JWS', async () => {
    vi.mocked(service.getList).mockResolvedValue(LIST)

    const response = await request(app.getHttpServer()).get('/trust-list/eaa-providers').expect(200)

    expect(response.text).toBe(LIST)
    expect(response.headers['content-type']).toBe('application/jose; charset=utf-8')
    expect(service.getList).toHaveBeenCalledWith('eaa-providers')
  })
})
