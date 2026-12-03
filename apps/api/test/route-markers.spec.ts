import { METHOD_METADATA, ROUTE_ARGS_METADATA } from '@nestjs/common/constants.js';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum.js';
import type { z } from 'zod';
import { ModulesContainer, Reflector } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../src/app.factory.js';
import { parseConfig } from '../src/config/config.js';
import { ACCESS } from '../src/http/access.js';
import type { Access } from '../src/http/access.js';
import { RESPONSE_SCHEMA } from '../src/http/response-schema.js';
import { ZodValidationPipe } from '../src/http/validation.js';
import { UNUSED_STORAGE } from './support/config.js';

interface RouteHandler {
  readonly route: string;
  readonly name: string;
  readonly handler: object;
  readonly controller: object;
}

interface RouteArgument {
  readonly index: number;
  readonly pipes?: readonly unknown[];
}

/** Where a route argument comes from, for the ones a client controls. */
const CLIENT_INPUT: ReadonlyMap<number, string> = new Map([
  [RouteParamtypes.BODY, 'body'],
  [RouteParamtypes.QUERY, 'query'],
  [RouteParamtypes.PARAM, 'path'],
]);

/** True when the schema refuses a key it does not know (`z.strictObject`). */
function refusesUnknownKeys(schema: z.ZodType): boolean {
  const result = schema.safeParse({ notInTheContract: 'x' });
  return !result.success && result.error.issues.some((issue) => issue.code === 'unrecognized_keys');
}

/** Every method of every controller in the app that Nest registers as a route. */
function routeHandlers(app: NestFastifyApplication): RouteHandler[] {
  const handlers: RouteHandler[] = [];
  for (const module of app.get(ModulesContainer).values()) {
    for (const wrapper of module.controllers.values()) {
      const controller: unknown = wrapper.metatype;
      if (typeof controller !== 'function') continue;
      const prototype = controller.prototype as Record<string, unknown>;
      for (const name of Object.getOwnPropertyNames(prototype)) {
        const handler = prototype[name];
        if (typeof handler !== 'function' || name === 'constructor') continue;
        if (Reflect.getMetadata(METHOD_METADATA, handler) === undefined) continue;
        handlers.push({ route: `${controller.name}.${name}`, name, handler, controller });
      }
    }
  }
  return handlers;
}

/**
 * ADR 0013 (deny by default) and docs/api-conventions.md: every route says who may call it
 * and which contract schema its response is parsed through. The guard and the interceptor
 * answer 500 at runtime when either is missing; this test catches it before any request.
 */
describe('route markers', () => {
  let app: NestFastifyApplication;
  let handlers: RouteHandler[];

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
    handlers = routeHandlers(app);
  });

  afterAll(async () => {
    await app.close();
  });

  it('finds the app’s routes', () => {
    expect(handlers.map(({ route }) => route)).toEqual(
      expect.arrayContaining(['HealthController.live', 'AuthController.me']),
    );
  });

  it('every route has @Public() or @Authenticated()', () => {
    const reflector = app.get(Reflector);
    const unmarked = handlers
      .filter(({ handler, controller }) => {
        // Both are the decorated function objects Nest stores metadata on.
        const targets = [handler, controller] as [() => void, () => void];
        return reflector.getAllAndOverride<unknown>(ACCESS, targets) === undefined;
      })
      .map(({ route }) => route);
    expect(unmarked).toEqual([]);
  });

  // docs/api-conventions.md: every input is validated with a contract schema, and request
  // schemas are strict. A raw @Body()/@Query()/@Param(), or a schema loosened to z.object,
  // would let unknown fields through (mass assignment) without any other test noticing (#102).
  it('every body, query and path argument is validated with a strict schema', () => {
    const problems: string[] = [];
    for (const { route, name, controller } of handlers) {
      const args = (Reflect.getMetadata(ROUTE_ARGS_METADATA, controller, name) ?? {}) as Record<
        string,
        RouteArgument
      >;
      for (const [key, arg] of Object.entries(args)) {
        const source = CLIENT_INPUT.get(Number(key.split(':')[0]));
        if (source === undefined) continue;
        const pipe = arg.pipes?.find((candidate) => candidate instanceof ZodValidationPipe);
        if (pipe === undefined) {
          problems.push(`${route}: ${source} argument ${String(arg.index)} is not validated`);
          continue;
        }
        const { schema } = pipe as unknown as { schema: z.ZodType };
        if (!refusesUnknownKeys(schema)) {
          problems.push(`${route}: the ${source} schema accepts unknown keys`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  // The permission each route needs, pinned: a write route marked `catalog:read`, or a
  // marker dropped to @Authenticated(), fails here even while every role holds both (#109).
  it('every route needs exactly the access it is meant to', () => {
    const reflector = app.get(Reflector);
    const actual = Object.fromEntries(
      handlers.map(({ route, handler, controller }) => {
        const targets = [handler, controller] as [() => void, () => void];
        const access = reflector.getAllAndOverride<Access | undefined>(ACCESS, targets);
        return [route, typeof access === 'object' ? access.permission : access];
      }),
    );
    expect(actual).toEqual({
      'AccountController.changePassword': 'authenticated',
      'AccountController.listSessions': 'authenticated',
      'AccountController.revokeSession': 'authenticated',
      'AdminCategoriesController.create': 'catalog:write',
      'AdminCategoriesController.list': 'catalog:read',
      'AdminCategoriesController.remove': 'catalog:write',
      'AdminCategoriesController.update': 'catalog:write',
      'AdminImagesController.add': 'catalog:write',
      'AdminImagesController.createUpload': 'catalog:write',
      'AdminImagesController.remove': 'catalog:write',
      'AdminImagesController.update': 'catalog:write',
      'AdminProductsController.addVariant': 'catalog:write',
      'AdminProductsController.create': 'catalog:write',
      'AdminProductsController.get': 'catalog:read',
      'AdminProductsController.list': 'catalog:read',
      'AdminProductsController.remove': 'catalog:write',
      'AdminProductsController.update': 'catalog:write',
      'AdminUsersController.changeRole': 'users:manage',
      'AdminUsersController.list': 'users:read',
      'AdminUsersController.revokeSessions': 'users:manage',
      'AdminVariantsController.getStock': 'inventory:read',
      'AdminVariantsController.remove': 'catalog:write',
      'AdminVariantsController.setStock': 'inventory:write',
      'AdminVariantsController.update': 'catalog:write',
      'AuthController.login': 'public',
      'AuthController.logout': 'authenticated',
      'AuthController.me': 'authenticated',
      'AuthController.register': 'public',
      'HealthController.live': 'public',
      'HealthController.ready': 'public',
      'StoreCatalogController.categories': 'public',
      'StoreCatalogController.product': 'public',
      'StoreCatalogController.products': 'public',
    });
  });

  it('every route has @ResponseSchema()', () => {
    const missing = handlers
      .filter(({ handler }) => Reflect.getMetadata(RESPONSE_SCHEMA, handler) === undefined)
      .map(({ route }) => route);
    expect(missing).toEqual([]);
  });
});
