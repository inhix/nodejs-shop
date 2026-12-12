import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { createOpenApiDocument } from './openapi.js';

describe('openapi.json', () => {
  it('is up to date with the schemas (run `pnpm generate` if this fails)', () => {
    const committed: unknown = JSON.parse(
      readFileSync(new URL('../openapi.json', import.meta.url), 'utf8'),
    );
    expect(committed).toEqual(JSON.parse(JSON.stringify(createOpenApiDocument())));
  });

  // What every operation shares (#128): the generated client types these errors, and refuses a
  // call without its body at compile time.
  describe('every operation but the health probes', () => {
    const operations = Object.entries(createOpenApiDocument().paths ?? {})
      .filter(([path]) => !path.startsWith('/health/'))
      .flatMap(([path, item]) =>
        (['get', 'post', 'put', 'patch', 'delete'] as const).flatMap((method) => {
          const operation = item[method];
          return operation === undefined ? [] : [{ name: `${method} ${path}`, operation }];
        }),
      );

    it('exists', () => {
      expect(operations.length).toBeGreaterThan(20);
    });

    it.each(operations)('$name documents 429 and 503 with Retry-After', ({ operation }) => {
      for (const status of ['429', '503']) {
        expect(operation.responses?.[status], status).toMatchObject({
          headers: { 'Retry-After': { required: true } },
        });
      }
    });

    it.each(operations.filter(({ operation }) => operation.requestBody !== undefined))(
      '$name documents 413 and 415, which Fastify answers before the route (#185 J15)',
      ({ operation }) => {
        expect(Object.keys(operation.responses ?? {})).toEqual(
          expect.arrayContaining(['413', '415']),
        );
      },
    );

    it.each(operations.filter(({ operation }) => operation.requestBody !== undefined))(
      '$name requires its body',
      ({ operation }) => {
        expect(operation.requestBody).toMatchObject({ required: true });
      },
    );

    it.each(operations.filter(({ operation }) => operation.responses?.['400'] !== undefined))(
      '$name types a 400 as a validation problem or a plain problem',
      ({ operation }) => {
        expect(operation.responses?.['400']).toMatchObject({
          content: {
            'application/problem+json': {
              schema: {
                anyOf: [
                  { $ref: '#/components/schemas/ValidationProblem' },
                  { $ref: '#/components/schemas/ProblemDetails' },
                ],
              },
            },
          },
        });
      },
    );
  });

  it('keeps the formats a plain string would lose (#128)', () => {
    const document = JSON.parse(JSON.stringify(createOpenApiDocument())) as {
      paths: Record<string, { get?: { parameters?: { name: string; schema: unknown }[] } }>;
      components: { schemas: Record<string, { properties: Record<string, unknown> }> };
    };
    const inStock = document.paths['/store/products']?.get?.parameters?.find(
      (parameter) => parameter.name === 'inStock',
    );
    expect(inStock?.schema).toMatchObject({ type: 'string', enum: ['true', 'false'] });
    for (const request of ['RegisterRequest', 'LoginRequest']) {
      expect(document.components.schemas[request]?.properties.email, request).toMatchObject({
        format: 'email',
      });
    }
  });

  it('leaves the health probes out of the rate limit', () => {
    const paths = createOpenApiDocument().paths ?? {};
    expect(paths['/health/live']?.get?.responses?.['429']).toBeUndefined();
    expect(paths['/health/ready']?.get?.responses?.['429']).toBeUndefined();
  });
});
