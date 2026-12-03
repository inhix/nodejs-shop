import { METHOD_METADATA } from '@nestjs/common/constants.js';
import { ModulesContainer, Reflector } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../src/app.factory.js';
import { parseConfig } from '../src/config/config.js';
import { ACCESS } from '../src/http/access.js';
import { RESPONSE_SCHEMA } from '../src/http/response-schema.js';
import { UNUSED_STORAGE } from './support/config.js';

interface RouteHandler {
  readonly route: string;
  readonly handler: object;
  readonly controller: object;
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
        handlers.push({ route: `${controller.name}.${name}`, handler, controller });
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

  it('every route has @ResponseSchema()', () => {
    const missing = handlers
      .filter(({ handler }) => Reflect.getMetadata(RESPONSE_SCHEMA, handler) === undefined)
      .map(({ route }) => route);
    expect(missing).toEqual([]);
  });
});
