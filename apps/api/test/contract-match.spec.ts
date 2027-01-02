import {
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
  ROUTE_ARGS_METADATA,
} from '@nestjs/common/constants.js';
import { RequestMethod } from '@nestjs/common';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum.js';
import { ModulesContainer } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { API_PATHS } from '@shop/contracts/openapi';
import type { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../src/app.factory.js';
import { parseConfig } from '../src/config/config.js';
import { RESPONSE_SCHEMA } from '../src/http/response-schema.js';
import { ZodValidationPipe } from '../src/http/validation.js';
import { UNUSED_STORAGE } from './support/config.js';

const METHODS: Partial<Record<RequestMethod, 'get' | 'post' | 'put' | 'patch' | 'delete'>> = {
  [RequestMethod.GET]: 'get',
  [RequestMethod.POST]: 'post',
  [RequestMethod.PUT]: 'put',
  [RequestMethod.PATCH]: 'patch',
  [RequestMethod.DELETE]: 'delete',
};

const INPUTS = [
  [RouteParamtypes.BODY, 'body'],
  [RouteParamtypes.QUERY, 'query'],
  [RouteParamtypes.PARAM, 'path'],
] as const;

interface Route {
  readonly name: string;
  readonly method: string;
  readonly path: string;
  readonly inputs: Partial<Record<'body' | 'query' | 'path', z.ZodType>>;
  readonly status: number;
  readonly response: z.ZodType | undefined;
}

/** `:id` segments as OpenAPI `{id}`, joined into one path. */
function joinPath(...parts: (string | string[] | undefined)[]): string {
  const segments = parts
    .flatMap((part) => part ?? [])
    .flatMap((part) => part.split('/'))
    .filter((segment) => segment !== '');
  return `/${segments.map((segment) => segment.replace(/^:(\w+)$/, '{$1}')).join('/')}`;
}

/** What each route actually does, read from the decorators Nest acts on. */
function routes(app: NestFastifyApplication): Route[] {
  const found: Route[] = [];
  for (const module of app.get(ModulesContainer).values()) {
    for (const wrapper of module.controllers.values()) {
      const controller: unknown = wrapper.metatype;
      if (typeof controller !== 'function') continue;
      const prototype = controller.prototype as Record<string, unknown>;
      for (const name of Object.getOwnPropertyNames(prototype)) {
        const handler = prototype[name];
        if (typeof handler !== 'function' || name === 'constructor') continue;
        const requestMethod = Reflect.getMetadata(METHOD_METADATA, handler) as
          RequestMethod | undefined;
        if (requestMethod === undefined) continue;
        const method = METHODS[requestMethod] ?? String(requestMethod);
        const args = (Reflect.getMetadata(ROUTE_ARGS_METADATA, controller, name) ?? {}) as Record<
          string,
          { pipes?: readonly unknown[] }
        >;
        const inputs: Route['inputs'] = {};
        for (const [key, arg] of Object.entries(args)) {
          const type = Number(key.split(':')[0]);
          const input = INPUTS.find(([kind]) => (kind as number) === type)?.[1];
          const pipe = arg.pipes?.find((candidate) => candidate instanceof ZodValidationPipe);
          if (input !== undefined && pipe !== undefined) {
            inputs[input] = (pipe as unknown as { schema: z.ZodType }).schema;
          }
        }
        found.push({
          name: `${controller.name}.${name}`,
          method,
          path: joinPath(
            Reflect.getMetadata(PATH_METADATA, controller) as string | string[] | undefined,
            Reflect.getMetadata(PATH_METADATA, handler) as string | string[] | undefined,
          ),
          inputs,
          // Nest's defaults when no @HttpCode is set.
          status:
            (Reflect.getMetadata(HTTP_CODE_METADATA, handler) as number | undefined) ??
            (method === 'post' ? 201 : 200),
          response: Reflect.getMetadata(RESPONSE_SCHEMA, handler) as z.ZodType | undefined,
        });
      }
    }
  }
  return found;
}

type Operation = NonNullable<(typeof API_PATHS)[string]['get']>;

/** The body schema: JSON, a form for provider callbacks (LiqPay, #177), a PDF to print (#440), a stream (#549) or a photo (#822). */
function bodySchema(holder: unknown): unknown {
  const content = (holder as { content?: Record<string, { schema?: unknown }> } | undefined)
    ?.content;
  return (
    content?.['application/json'] ??
    content?.['application/x-www-form-urlencoded'] ??
    content?.['application/pdf'] ??
    content?.['application/x-ndjson'] ??
    content?.['image/webp']
  )?.schema;
}

/** The ways one route differs from its documented operation. */
function differences(route: Route, operation: Operation): string[] {
  const found: string[] = [];
  const params = operation.requestParams as Partial<Record<'query' | 'path', unknown>> | undefined;
  const documented = {
    body: bodySchema(operation.requestBody),
    query: params?.query,
    path: params?.path,
  };
  for (const input of ['body', 'query', 'path'] as const) {
    if (route.inputs[input] !== documented[input]) {
      found.push(`its ${input} schema is not the documented one`);
    }
  }
  const responses = operation.responses as Record<string, unknown>;
  const success = Object.keys(responses).filter((status) => /^2\d\d$/.test(status));
  if (success.length !== 1 || Number(success[0]) !== route.status) {
    found.push(`it answers ${String(route.status)}, documented ${success.join(', ') || 'nothing'}`);
  }
  const documentedResponse = bodySchema(responses[String(route.status)]);
  if (route.status === 204) {
    if (documentedResponse !== undefined) found.push('a 204 is documented with a body');
    if (route.response?.def.type !== 'undefined') found.push('a 204 parses a response body');
  } else if (route.response !== documentedResponse) {
    found.push('its response schema is not the documented one');
  }
  return found;
}

// contract.spec.ts checks that the routes and the document list the same paths. This checks
// what each one does: a route could validate another schema, answer another status or parse
// its response with another schema than the generated client expects, with every test green
// (#128, F1). Comparing the schema objects themselves leaves no room for near-copies.
describe('every route does what openapi.json says', () => {
  let app: NestFastifyApplication;
  let found: Route[];

  beforeAll(async () => {
    app = await createApp(
      parseConfig({
        ...UNUSED_STORAGE,
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        DATABASE_URL: 'postgres://test:test@127.0.0.1:1/test',
        REDIS_URL: 'redis://127.0.0.1:1',
      }),
    );
    await app.init();
    found = routes(app);
  });

  afterAll(async () => {
    await app.close();
  });

  it('finds every route', () => {
    expect(found.length).toBeGreaterThan(30);
  });

  it('validates, answers and parses exactly as documented', () => {
    const problems = found.flatMap((route) => {
      const operation = API_PATHS[route.path]?.[route.method as 'get'];
      if (operation === undefined)
        return [`${route.name}: ${route.method} ${route.path} is not documented`];
      return differences(route, operation).map((problem) => `${route.name}: ${problem}`);
    });
    expect(problems).toEqual([]);
  });
});
