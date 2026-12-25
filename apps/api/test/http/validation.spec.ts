import { Controller, Get, Module, Post } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  idParamsSchema,
  paginatedSchema,
  paginationQuerySchema,
  problemDetailsSchema,
  validationProblemSchema,
} from '@shop/contracts';
import type { IdParams, PaginationQuery, ValidationProblem } from '@shop/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { createApp } from '../../src/app.factory.js';
import { AppModule } from '../../src/app.module.js';
import { parseConfig } from '../../src/config/config.js';
import { Public } from '../../src/http/access.js';
import { ResponseSchema } from '../../src/http/response-schema.js';
import { ValidBody, ValidParams, ValidQuery } from '../../src/http/validation.js';
import { UNUSED_STORAGE } from '../support/config.js';

const ID = '0190a8e2-8f4c-7cc0-9d3e-5a1b2c3d4e5f';

/** `ANY_TEXT` is typed `any`; this keeps the matcher typed inside objects. */
const ANY_TEXT = expect.any(String) as string;

const createThingSchema = z.strictObject({
  name: z.string().min(1),
  nested: z.strictObject({ quantity: z.int().min(1) }).optional(),
});
const thingSchema = z.object({ id: z.uuid(), name: z.string() });
const thingListSchema = paginatedSchema(thingSchema).extend({ limit: z.int() });

/** Exists only in this test, so the contract test's route list is unaffected. */
@Controller('test-things')
@Public()
class ThingsController {
  @Post()
  @ResponseSchema(thingSchema)
  create(@ValidBody(createThingSchema) body: z.output<typeof createThingSchema>): unknown {
    // The extra field stands for a column the contract does not expose.
    return { id: ID, name: body.name, passwordHash: 'argon2id$secret' };
  }

  @Get()
  @ResponseSchema(thingListSchema)
  list(@ValidQuery(paginationQuerySchema) query: PaginationQuery): unknown {
    return { items: [], nextCursor: null, limit: query.limit };
  }

  @Get('no-schema')
  noSchema(): unknown {
    return { secret: 'raw data' };
  }

  @Get('broken-response')
  @ResponseSchema(thingSchema)
  brokenResponse(): unknown {
    return { id: 'not-a-uuid', name: 'x' };
  }

  @Get(':id')
  @ResponseSchema(thingSchema)
  get(@ValidParams(idParamsSchema) params: IdParams): unknown {
    return { id: params.id, name: 'x' };
  }
}

/** Has no access marker: the deny-by-default guard must refuse it (ADR 0013). */
@Controller('test-unmarked')
class UnmarkedController {
  @Get()
  @ResponseSchema(z.object({ secret: z.string() }))
  get(): unknown {
    return { secret: 'raw data' };
  }
}

@Module({})
class ValidationTestModule {}

describe('request validation and response schemas (HTTP)', () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    const config = parseConfig({
      ...UNUSED_STORAGE,
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      // Requests come from a trusted proxy (inject's 127.0.0.1), as behind Next.js and the
      // load balancer, so the request IDs these tests send are used (#100).
      TRUST_PROXY: '127.0.0.1',
      DATABASE_URL: 'postgres://test:test@127.0.0.1:1/test',
      REDIS_URL: 'redis://127.0.0.1:1',
    });
    app = await createApp(config, {
      module: ValidationTestModule,
      imports: [AppModule.forRoot(config)],
      controllers: [ThingsController, UnmarkedController],
    });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app.close();
  });

  // Every route is covered by test/route-markers.spec.ts; these answered 500 (#425 N6, #470 S15).
  it.each([
    ['/store/products?q=a%00b', '/q'],
    ['/store/facets?q=a%00b', '/q'],
    ['/store/suggestions?q=a%00b', '/q'],
    ['/store/delivery/cities?q=a%00b', '/q'],
    [`/store/delivery/points?cityId=${ID}&q=a%00b`, '/q'],
    ['/store/products/a%00b', '/slug'],
  ])('refuses a NUL in %s with 400, before any query', async (url, pointer) => {
    const response = await app.inject({ method: 'GET', url });
    expect(response.statusCode).toBe(400);
    expect(validationProblem(response).errors).toEqual([
      expect.objectContaining({ pointer, code: 'nul_character' }),
    ]);
  });

  async function post(payload: string, contentType = 'application/json') {
    return app.inject({
      method: 'POST',
      url: '/test-things',
      headers: { 'content-type': contentType, 'x-request-id': 'trace-1' },
      payload,
    });
  }

  function validationProblem(response: { json: () => unknown; headers: Record<string, unknown> }) {
    expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
    return validationProblemSchema.parse(response.json());
  }

  it('passes a valid body and strips fields the response contract does not list', async () => {
    const response = await post(JSON.stringify({ name: 'Mug' }));
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({ id: ID, name: 'Mug' });
  });

  it('rejects an invalid body with every invalid and unknown field', async () => {
    const response = await post(
      JSON.stringify({ name: '', nested: { quantity: 0 }, role: 'admin' }),
    );
    expect(response.statusCode).toBe(400);
    const problem: ValidationProblem = validationProblem(response);
    expect(problem).toMatchObject({
      code: 'validation_error',
      instance: '/test-things',
      requestId: 'trace-1',
    });
    expect(problem.errors.map(({ in: part, pointer, code }) => ({ part, pointer, code }))).toEqual([
      { part: 'body', pointer: '/name', code: 'too_small' },
      { part: 'body', pointer: '/nested/quantity', code: 'too_small' },
      { part: 'body', pointer: '/role', code: 'unrecognized_keys' },
    ]);
  });

  it('rejects a missing body as a validation problem for the whole body', async () => {
    const response = await app.inject({ method: 'POST', url: '/test-things' });
    expect(response.statusCode).toBe(400);
    expect(validationProblem(response).errors).toEqual([
      { in: 'body', pointer: '', code: 'invalid_type', detail: ANY_TEXT },
    ]);
  });

  // Fastify rejects these before a handler runs; Nest's Fastify adapter turns them into
  // HttpExceptions. These cases guard that path across Nest and Fastify upgrades.
  it.each([
    ['malformed JSON', '{"name":', 'application/json', 400, 'bad_request'],
    ['an empty JSON body', '', 'application/json', 400, 'bad_request'],
    ['an unsupported content type', '<name/>', 'application/xml', 415, 'unsupported_media_type'],
    [
      'a body over the 1 MiB limit',
      JSON.stringify({ name: 'x'.repeat(1_100_000) }),
      'application/json',
      413,
      'payload_too_large',
    ],
  ])(
    'answers %s with a Problem Details %i, not a 500',
    async (_name, payload, type, status, code) => {
      const response = await post(payload, type);
      expect(response.statusCode).toBe(status);
      expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
      const problem = problemDetailsSchema.parse(response.json());
      expect(problem).toMatchObject({
        status,
        code,
        requestId: 'trace-1',
        detail: ANY_TEXT,
      });
    },
  );

  it('converts query strings and applies defaults', async () => {
    expect((await app.inject({ method: 'GET', url: '/test-things?limit=5' })).json()).toMatchObject(
      { limit: 5 },
    );
    expect((await app.inject({ method: 'GET', url: '/test-things' })).json()).toMatchObject({
      limit: 20,
    });
  });

  it.each([
    ['limit=abc', '/limit', 'invalid_type'],
    ['limit=1000', '/limit', 'too_big'],
    // The first page size over the limit, not only a far-off one (#128).
    ['limit=101', '/limit', 'too_big'],
    ['page=2', '/page', 'unrecognized_keys'],
  ])('rejects the query %s', async (query, pointer, code) => {
    const response = await app.inject({ method: 'GET', url: `/test-things?${query}` });
    expect(response.statusCode).toBe(400);
    expect(validationProblem(response).errors).toEqual([
      { in: 'query', pointer, code, detail: ANY_TEXT },
    ]);
  });

  it('validates path parameters', async () => {
    expect((await app.inject({ method: 'GET', url: `/test-things/${ID}` })).statusCode).toBe(200);
    const response = await app.inject({ method: 'GET', url: '/test-things/42' });
    expect(response.statusCode).toBe(400);
    expect(validationProblem(response).errors).toEqual([
      { in: 'params', pointer: '/id', code: 'invalid_format', detail: ANY_TEXT },
    ]);
  });

  it('fails closed with a 500 when a route has no access marker', async () => {
    const response = await app.inject({ method: 'GET', url: '/test-unmarked' });
    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain('raw data');
  });

  it('fails closed with a 500 when a route has no response schema', async () => {
    const response = await app.inject({ method: 'GET', url: '/test-things/no-schema' });
    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain('raw data');
  });

  it('answers 500 when a response breaks its own contract', async () => {
    const response = await app.inject({ method: 'GET', url: '/test-things/broken-response' });
    expect(response.statusCode).toBe(500);
    expect(problemDetailsSchema.parse(response.json())).toMatchObject({
      code: 'internal_server_error',
    });
    expect(response.body).not.toContain('not-a-uuid');
  });
});
