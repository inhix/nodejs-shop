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
import { ValidationProblemException, ZodValidationPipe } from '../src/http/validation.js';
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

/**
 * Provider webhooks may accept unknown keys (docs/api-conventions.md, #171): the provider adds
 * fields without notice, and refusing its signed update would lose a payment. Nothing is mass
 * assigned from them: the handler picks fields by name. Still validated with a contract schema.
 */
const LOOSE_BY_DESIGN: ReadonlySet<string> = new Set(['WebhooksController.monobank']);

/** True when the argument's own pipe refuses a NUL, whatever the schema says about the text. */
function refusesNul(pipe: ZodValidationPipe<z.ZodType>): boolean {
  try {
    pipe.transform({ anything: ['a\u0000b'] });
  } catch (error) {
    if (!(error instanceof ValidationProblemException)) throw error;
    const { errors } = error.extensions as { errors: { code: string }[] };
    return errors[0]?.code === 'nul_character';
  }
  return false;
}

/** True when the schema refuses a key it does not know (`z.strictObject`). */
function refusesUnknownKeys(schema: z.ZodType): boolean {
  const result = schema.safeParse({ notInTheContract: 'x' });
  return !result.success && result.error.issues.some((issue) => issue.code === 'unrecognized_keys');
}

interface SchemaDef {
  readonly type: string;
  readonly shape?: Record<string, { def: SchemaDef }>;
  readonly catchall?: { def: SchemaDef };
  readonly element?: { def: SchemaDef };
  readonly innerType?: { def: SchemaDef };
  readonly in?: { def: SchemaDef };
  readonly options?: readonly { def: SchemaDef }[];
  readonly valueType?: { def: SchemaDef };
  readonly items?: readonly { def: SchemaDef }[];
}

/**
 * Where a schema has an object that does not refuse unknown keys, nested anywhere (#128, F5):
 * a loose `price` inside a variant would drop an unknown key silently, where the API refuses
 * it everywhere else. Paths are JSON-Pointer-like (`/variants/*\/price`).
 */
function looseObjects(def: SchemaDef, path = ''): string[] {
  const children = (entries: [string, { def: SchemaDef } | undefined][]) =>
    entries.flatMap(([segment, child]) =>
      child === undefined ? [] : looseObjects(child.def, `${path}${segment}`),
    );
  switch (def.type) {
    case 'object':
      return [
        ...(def.catchall?.def.type === 'never' ? [] : [path || '/']),
        ...children(Object.entries(def.shape ?? {}).map(([key, child]) => [`/${key}`, child])),
      ];
    case 'array':
      return children([['/*', def.element]]);
    case 'record':
      return children([['/*', def.valueType]]);
    case 'pipe':
      return children([['', def.in]]);
    case 'union':
      return children((def.options ?? []).map((option) => ['', option]));
    case 'tuple':
      return children((def.items ?? []).map((item, index) => [`/${String(index)}`, item]));
    default:
      return def.innerType === undefined ? [] : children([['', def.innerType]]);
  }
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
    const exempted = new Set<string>();
    for (const { route, name, controller } of handlers) {
      const args = (Reflect.getMetadata(ROUTE_ARGS_METADATA, controller, name) ?? {}) as Record<
        string,
        RouteArgument
      >;
      for (const [key, arg] of Object.entries(args)) {
        const source = CLIENT_INPUT.get(Number(key.split(':')[0]));
        if (source === undefined) continue;
        const pipe = arg.pipes?.find(
          (candidate): candidate is ZodValidationPipe<z.ZodType> =>
            candidate instanceof ZodValidationPipe,
        );
        if (pipe === undefined) {
          problems.push(`${route}: ${source} argument ${String(arg.index)} is not validated`);
          continue;
        }
        const { schema } = pipe as unknown as { schema: z.ZodType };
        // Postgres stores no NUL in a text: unrefused, it is a 500 at the first query (#425 N6).
        if (refusesNul(pipe) === (LOOSE_BY_DESIGN.has(route) && source === 'body')) {
          problems.push(`${route}: the ${source} argument must refuse a NUL, a webhook must not`);
        }
        if (LOOSE_BY_DESIGN.has(route) && source === 'body') {
          exempted.add(route);
          if (refusesUnknownKeys(schema)) problems.push(`${route}: strict now, drop the exemption`);
          continue;
        }
        // The file itself (#822): it has no keys.
        if (schema.safeParse(new Uint8Array()).success) continue;
        if (!refusesUnknownKeys(schema)) {
          problems.push(`${route}: the ${source} schema accepts unknown keys`);
        }
        for (const loose of looseObjects((schema as unknown as { def: SchemaDef }).def)) {
          problems.push(`${route}: the ${source} schema accepts unknown keys at ${loose}`);
        }
      }
    }
    expect(problems).toEqual([]);
    // Every exemption names a real webhook body, so the list cannot outlive its routes.
    expect([...exempted].sort()).toEqual([...LOOSE_BY_DESIGN].sort());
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
      'AccountCartController.merge': 'authenticated',
      'AccountOrdersController.get': 'authenticated',
      'AccountOrdersController.list': 'authenticated',
      'LastDeliveryController.get': 'authenticated',
      'AccountController.updateProfile': 'authenticated',
      'AccountController.changePassword': 'authenticated',
      'AccountController.resendVerification': 'authenticated',
      'AccountController.listSessions': 'authenticated',
      'AccountController.revokeOtherSessions': 'authenticated',
      'AccountController.revokeSession': 'authenticated',
      'AdminCategoriesController.create': 'catalog:write',
      'AdminCategoriesController.createImageUpload': 'catalog:write',
      'AdminCategoriesController.list': 'catalog:read',
      'AdminCategoriesController.order': 'catalog:write',
      'AdminCategoriesController.remove': 'catalog:write',
      'AdminCategoriesController.removeImage': 'catalog:write',
      'AdminCategoriesController.setImage': 'catalog:write',
      'AdminCategoriesController.update': 'catalog:write',
      'DetailsTemplatesController.create': 'catalog:write',
      'DetailsTemplatesController.list': 'catalog:read',
      'DetailsTemplatesController.remove': 'catalog:write',
      'DetailsTemplatesController.update': 'catalog:write',
      'AdminSearchesController.hide': 'catalog:write',
      'AdminSearchesController.list': 'catalog:read',
      'AdminSearchesController.show': 'catalog:write',
      'AdminImagesController.add': 'catalog:write',
      'AdminImagesController.createUpload': 'catalog:write',
      'AdminImagesController.order': 'catalog:write',
      'TextImagesController.add': 'catalog:write',
      'TextImagesController.createUpload': 'catalog:write',
      'AdminImagesController.remove': 'catalog:write',
      'AdminImagesController.update': 'catalog:write',
      'AdminCodBlocksController.create': 'orders:write',
      'AdminCodBlocksController.lift': 'orders:write',
      'AdminCodBlocksController.list': 'orders:write',
      'AdminDiscountCodesController.create': 'discounts:write',
      'AdminDiscountCodesController.get': 'discounts:write',
      'AdminDiscountCodesController.list': 'discounts:write',
      'AdminDiscountCodesController.remove': 'discounts:write',
      'AdminDiscountCodesController.update': 'discounts:write',
      'AdminOrdersController.addNote': 'orders:write',
      'AdminOrdersController.removeNote': 'orders:write',
      'AdminOrdersController.cancel': 'orders:write',
      'AdminOrdersController.changeDelivery': 'orders:write',
      'AdminOrdersController.closeParcel': 'orders:write',
      'StoreDiscountCodesController.check': 'public',
      'AdminContactLinksController.get': 'settings:write',
      'AdminContactLinksController.save': 'settings:write',
      'StoreContactLinksController.get': 'public',
      'AdminInfoLineController.get': 'settings:write',
      'AdminInfoLineController.save': 'settings:write',
      'StoreInfoLineController.get': 'public',
      'AdminContactDetailsController.get': 'settings:write',
      'AdminContactDetailsController.save': 'settings:write',
      'AdminPagesController.home': 'settings:write',
      'AdminPagesController.page': 'settings:write',
      'AdminPagesController.restore': 'settings:write',
      'AdminPagesController.saveHome': 'settings:write',
      'AdminPagesController.savePage': 'settings:write',
      'AdminPagesController.version': 'settings:write',
      'AdminPagesController.versions': 'settings:write',
      'StoreContactDetailsController.get': 'public',
      'StorePagesController.home': 'public',
      'StorePagesController.page': 'public',
      'AdminLanguagesController.get': 'settings:write',
      'AdminLanguagesController.save': 'settings:write',
      'StoreLanguagesController.get': 'public',
      'StoreReviewsController.list': 'public',
      'StoreReviewsController.ofOrder': 'public',
      'StoreReviewsController.send': 'public',
      'StoreReviewsController.sendPhoto': 'public',
      'StoreSupportController.send': 'public',
      'AdminOrdersController.get': 'orders:read',
      'AdminOrdersController.list': 'orders:read',
      'AdminOverviewController.get': 'orders:read',
      'AdminReviewsController.approve': 'feedback:moderate',
      'AdminReviewsController.list': 'feedback:moderate',
      'AdminReviewsController.photo': 'feedback:moderate',
      'AdminReviewsController.refuse': 'feedback:moderate',
      'AdminReviewsController.reply': 'feedback:moderate',
      'AdminReportsController.sales': 'reports:read',
      'AdminOrdersController.recordRefund': 'orders:write',
      'AdminOrdersController.recordReceipt': 'orders:write',
      'AdminOrdersController.refundByTransfer': 'orders:write',
      'AdminOrdersController.returnLate': 'orders:write',
      'AdminOrdersController.returnOrder': 'orders:write',
      'AdminOrdersController.startFulfilment': 'orders:write',
      'AdminAssistantController.ask': 'assistant:use',
      'AdminAssistantController.sendRequest': 'requests:send',
      'AdminAssistantController.status': 'assistant:use',
      'AdminAssistantController.suggestProductText': 'catalog:write',
      'AdminAttentionController.list': 'orders:read',
      'AdminBulkShipmentsController.bulk': 'orders:write',
      'AdminBulkShipmentsController.print': 'orders:read',
      'AdminShipmentsController.cancel': 'orders:write',
      'AdminShipmentsController.create': 'orders:write',
      'AdminBulkProductsController.preview': 'catalog:write',
      'AdminBulkProductsController.save': 'catalog:write',
      'AdminProductsController.addVariant': 'catalog:write',
      'AdminProductsController.create': 'catalog:write',
      'AdminProductsController.get': 'catalog:read',
      'AdminProductsController.list': 'catalog:read',
      'AdminProductsController.remove': 'catalog:write',
      'AdminProductsController.update': 'catalog:write',
      'AdminUsersController.changeRole': 'users:manage',
      'AdminUsersController.deleteAccount': 'users:manage',
      'AdminUsersController.get': 'users:read',
      'AdminUsersController.list': 'users:read',
      'AdminUsersController.resetSecondFactor': 'users:manage',
      'AdminUsersController.revokeSessions': 'users:manage',
      'AdminVariantsController.getStock': 'inventory:read',
      'AdminVariantsController.remove': 'catalog:write',
      'AdminVariantsController.setStock': 'inventory:write',
      'AdminVariantsController.update': 'catalog:write',
      'AuthController.confirmPasswordReset': 'public',
      'AuthController.login': 'public',
      'AuthController.logout': 'authenticated',
      'AuthController.me': 'authenticated',
      'AuthController.register': 'public',
      'AuthController.requestPasswordReset': 'public',
      'AuthController.verifyEmail': 'authenticated',
      'GuestOrdersController.get': 'public',
      'HealthController.live': 'public',
      // Guests pay too: the order's customer or the holder of its token (#169).
      'OrderPaymentsController.create': 'public',
      'HealthController.ready': 'public',
      'HealthController.status': 'public',
      // Guests have carts; each call reaches only the caller's own cart (#159).
      // What a session that has not passed the second factor needs (ADR 0037).
      'SecondFactorController.confirm': 'authenticated',
      'SecondFactorController.recoveryCodes': 'authenticated',
      'SecondFactorController.start': 'authenticated',
      'SecondFactorController.status': 'authenticated',
      'SecondFactorController.verify': 'authenticated',
      'StoreBackInStockController.ask': 'public',
      'StoreBackInStockController.stop': 'public',
      'StoreCartController.addItem': 'public',
      'StoreCartController.get': 'public',
      'StoreCartController.removeItem': 'public',
      'StoreCartController.addSample': 'public',
      'StoreCartController.removeSample': 'public',
      'StoreCartController.updateItem': 'public',
      'StoreCatalogController.categories': 'public',
      'StoreCatalogController.category': 'public',
      // Counts for the catalog filters: public catalog data (ADR 0033).
      'StoreCatalogController.facets': 'public',
      'StoreCatalogController.suggestions': 'public',
      // Products only, never how many bought them (ADR 0036).
      'StoreCatalogController.popularFabrics': 'public',
      // Only whether anything is on sale today (#752).
      'StoreCatalogController.sales': 'public',
      // Texts only, never who searched (ADR 0035).
      'StoreCatalogController.popularSearches': 'public',
      // Guests check out too; it reaches only the caller's own cart (#167).
      'StoreCheckoutController.checkout': 'public',
      'StoreCheckoutController.options': 'public',
      // The provider has no session; its signature proves it (#171).
      'WebhooksController.monobank': 'public',
      'WebhooksController.liqpay': 'public',
      // The order's customer or a guest with its token (#174).
      'StoreOrderActionsController.cancel': 'public',
      'StoreOrderActionsController.switchToCod': 'public',
      'StoreCatalogController.product': 'public',
      'StoreCatalogController.productAddresses': 'public',
      'StoreCatalogController.products': 'public',
      // The delivery picker: the carrier's public directory, no customer data (#243).
      'StoreDeliveryController.cities': 'public',
      'StoreDeliveryController.points': 'public',
    });
  });

  it('every route has @ResponseSchema()', () => {
    const missing = handlers
      .filter(({ handler }) => Reflect.getMetadata(RESPONSE_SCHEMA, handler) === undefined)
      .map(({ route }) => route);
    expect(missing).toEqual([]);
  });
});
