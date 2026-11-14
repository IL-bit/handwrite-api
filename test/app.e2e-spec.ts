import { Body, Controller, Get, INestApplication, Post } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { IsString } from 'class-validator';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';

class ValidationBody {
  @IsString()
  name!: string;
}

@Controller('__test')
class TestController {
  @Post('validation')
  validate(@Body() body: ValidationBody): ValidationBody {
    return body;
  }

  @Get('failure')
  fail(): never {
    throw new Error('internal database message');
  }
}

describe('Application (e2e)', () => {
  let application: INestApplication;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [AppModule],
      controllers: [TestController],
    }).compile();

    application = module.createNestApplication();
    await application.init();
  });

  afterAll(async () => {
    await application.close();
  });

  it('GET /health reports unavailable mandatory runtime dependencies', async () => {
    const response = await request(application.getHttpServer())
      .get('/health')
      .expect(503);

    expect(response.headers['x-request-id']).toEqual(expect.any(String));
    expect(response.body).toMatchObject({
      status: 'error',
      timestamp: expect.any(String),
      database: 'up',
      migrations: 'up',
      storage: 'up',
    });
  });

  it('GET /health/live does not depend on external services', async () => {
    const response = await request(application.getHttpServer())
      .get('/health/live')
      .expect(200);
    expect(response.body).toEqual({
      status: 'ok',
      timestamp: expect.any(String),
    });
  });

  it('returns the common safe 404 response', async () => {
    const response = await request(application.getHttpServer())
      .get('/unknown')
      .expect(404);

    expect(response.body).toEqual({
      statusCode: 404,
      code: 'NOT_FOUND',
      message: 'Cannot GET /unknown',
      details: [],
      path: '/unknown',
      timestamp: expect.any(String),
      requestId: expect.any(String),
    });
  });

  it('returns the common validation response', async () => {
    const response = await request(application.getHttpServer())
      .post('/__test/validation')
      .send({ unexpected: true })
      .expect(400);

    expect(response.body).toEqual({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: 'Request validation failed',
      details: expect.any(Array),
      path: '/__test/validation',
      timestamp: expect.any(String),
      requestId: expect.any(String),
    });
  });

  it('does not expose unknown errors', async () => {
    const response = await request(application.getHttpServer())
      .get('/__test/failure')
      .expect(500);
    const serializedBody = JSON.stringify(response.body);

    expect(response.body).toEqual({
      statusCode: 500,
      code: 'INTERNAL_SERVER_ERROR',
      message: 'Internal server error',
      details: [],
      path: '/__test/failure',
      timestamp: expect.any(String),
      requestId: expect.any(String),
    });
    expect(serializedBody).not.toContain('internal database message');
    expect(serializedBody).not.toContain('stack');
  });
});
