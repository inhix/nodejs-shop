import { randomUUID } from 'node:crypto';

import { HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  adminCategoryListSchema,
  adminCategorySchema,
  adminProductListSchema,
  adminProductImageListSchema,
  adminProductImageSchema,
  adminProductSchema,
  imageUploadSchema,
  MAX_IMAGE_BYTES,
  MAX_TEXT_IMAGE_BYTES,
  problemDetailsSchema,
  productDetailSchema,
  sessionSchema,
  storeCategoryListSchema,
  storeProductListSchema,
  textImageSchema,
  validationProblemSchema,
} from '@shop/contracts';
import type {
  AdminCategory,
  AdminProduct,
  AdminProductImage,
  ImageUpload,
  Role,
} from '@shop/contracts';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { MAX_UPLOAD_AGE_MS } from '../../src/catalog/image-uploads.service.js';
import { CatalogService } from '../../src/catalog/catalog.service.js';
import { categories, photoSizes, productImages } from '../../src/catalog/catalog.schema.js';
import { photoSizeKey } from '../../src/catalog/photo-sizes.js';
import { parseConfig } from '../../src/config/config.js';
import { auditLog } from '../../src/platform/audit/audit.schema.js';
import { outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { S3ObjectStorage } from '../../src/platform/storage/s3-object-storage.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { pastSecondFactor } from '../support/second-factor.js';
import { postUpload, startStorage } from '../support/storage.js';
import type { TestStorage } from '../support/storage.js';

const PASSWORD = 'correct horse battery staple';

/** Files that start like their type. Storage and the API only look at the first bytes. */
function file(signature: readonly number[], size = 64): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set(signature);
  return bytes;
}
const PNG = file([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG = file([0xff, 0xd8, 0xff, 0xe0]);
const HTML = new TextEncoder().encode('<html><script>alert(1)</script></html>');

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

describe('product and category images (real Postgres and SeaweedFS)', () => {
  let database: MigratedDatabase;
  let storage: TestStorage;
  let app: NestFastifyApplication;
  /** The same API with storage unreachable, sharing the database (and so the sessions). */
  let offline: NestFastifyApplication;
  let staffToken: string;
  let categoryId: string;
  let counter = 0;

  async function start(storageSettings: Record<string, string>) {
    const instance = await createApp(
      parseConfig({
        ...storageSettings,
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        DATABASE_URL: database.url,
        REDIS_URL: 'redis://127.0.0.1:1',
      }),
    );
    await instance.init();
    await instance.getHttpAdapter().getInstance().ready();
    return instance;
  }

  beforeAll(async () => {
    [database, storage] = await Promise.all([createTestDatabase(), startStorage()]);
    app = await start({ ...storage.settings });
    offline = await start({ ...UNUSED_STORAGE });
    staffToken = await tokenFor('staff');
    const category = await call('POST', '/admin/categories', { name: { uk: 'Фото' } });
    categoryId = adminCategorySchema.parse(category.json()).id;
  });

  afterAll(async () => {
    await offline.close();
    await app.close();
    await Promise.all([database.stop(), storage.stop()]);
  });

  function unique(prefix: string): string {
    counter += 1;
    return `${prefix}-${String(counter)}`;
  }

  async function tokenFor(role: Role): Promise<string> {
    const email = `${unique('images')}@example.com`;
    await database.db.insert(users).values({
      email,
      passwordHash: await hashPassword(PASSWORD),
      firstName: 'Test',
      lastName: 'User',
      role,
    });
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email, password: PASSWORD },
    });
    return await pastSecondFactor(database.db, sessionSchema.parse(login.json()).token);
  }

  async function call(
    method: Method,
    url: string,
    payload?: Record<string, unknown>,
    token: string | null = staffToken,
    on = app,
  ) {
    const headers = token === null ? {} : { authorization: `Bearer ${token}` };
    return payload === undefined
      ? on.inject({ method, url, headers })
      : on.inject({ method, url, headers, payload });
  }

  async function newProduct(): Promise<AdminProduct> {
    const response = await call('POST', '/admin/products', {
      categoryId,
      name: { uk: unique('Сукня'), en: 'Dress' },
      status: 'active',
      variants: [
        { sku: unique('IMG'), price: { amount: 100, currency: 'UAH' }, attributes: { color: 'a' } },
        { sku: unique('IMG'), price: { amount: 100, currency: 'UAH' }, attributes: { color: 'b' } },
      ],
    });
    return adminProductSchema.parse(response.json());
  }

  async function uploadForm(productId: string, contentType = 'image/png'): Promise<ImageUpload> {
    const response = await call('POST', `/admin/products/${productId}/images/uploads`, {
      contentType,
    });
    expect(response.statusCode).toBe(200);
    return imageUploadSchema.parse(response.json());
  }

  /** Uploads a file and adds it: the admin app's whole flow. */
  async function addImage(
    productId: string,
    extra: Record<string, unknown> = {},
  ): Promise<AdminProductImage> {
    const form = await uploadForm(productId);
    expect((await postUpload(form, PNG)).status).toBe(204);
    const response = await call('POST', `/admin/products/${productId}/images`, {
      key: form.key,
      ...extra,
    });
    expect(response.statusCode).toBe(201);
    // So that the shop shows it at once (#643).
    const [change] = await database.db
      .select({ type: outboxEvents.eventType, productId: outboxEvents.aggregateId })
      .from(outboxEvents)
      .orderBy(desc(outboxEvents.createdAt), desc(outboxEvents.id))
      .limit(1);
    expect(change).toEqual({ type: 'catalog.changed', productId });
    return adminProductImageSchema.parse(response.json());
  }

  async function stored(key: string): Promise<boolean> {
    return storage.client.send(new HeadObjectCommand({ Bucket: storage.bucket, Key: key })).then(
      () => true,
      () => false,
    );
  }

  function code(response: { json: () => unknown }): string {
    return problemDetailsSchema.parse(response.json()).code;
  }

  function fieldCodes(response: { json: () => unknown }): string[] {
    return validationProblemSchema.parse(response.json()).errors.map((error) => error.code);
  }

  it('uploads straight to storage, adds the image, and shows it to customers', async () => {
    const product = await newProduct();
    const form = await uploadForm(product.id);
    expect(form.key).toMatch(new RegExp(`^products/${product.id}/[0-9a-f-]{36}\\.png$`));
    expect(form.maxBytes).toBe(MAX_IMAGE_BYTES);
    const minutes = (Date.parse(form.expiresAt) - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(9);
    expect(minutes).toBeLessThanOrEqual(10);

    expect(await postUpload(form, PNG)).toEqual({ status: 204, code: undefined });
    const response = await call('POST', `/admin/products/${product.id}/images`, {
      key: form.key,
      alt: { uk: 'Сукня спереду', en: 'Dress, front' },
    });
    expect(response.statusCode).toBe(201);
    const image = adminProductImageSchema.parse(response.json());
    expect(image).toMatchObject({
      productId: product.id,
      variantId: null,
      url: `${storage.settings.ASSETS_BASE_URL}/${image.key}`,
      sortOrder: 0,
      version: 1,
    });
    // The image is a copy at its own key; the upload is used up.
    expect(image.key).toMatch(new RegExp(`^products/${product.id}/[0-9a-f-]{36}\\.png$`));
    expect(image.key).not.toBe(form.key);
    expect(await stored(form.key)).toBe(false);

    // Anyone can load it, as customers will from CloudFront.
    const served = await fetch(image.url);
    expect(served.status).toBe(200);
    expect(served.headers.get('content-type')).toBe('image/png');
    expect(served.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(PNG);

    const admin = adminProductSchema.parse(
      (await call('GET', `/admin/products/${product.id}`)).json(),
    );
    expect(admin.images).toEqual([image]);

    const page = productDetailSchema.parse(
      (await call('GET', `/store/products/${product.slug}?locale=en`, undefined, null)).json(),
    );
    expect(page.images).toEqual([
      { url: image.url, copies: [], large: null, alt: 'Dress, front', variantId: null },
    ]);
    const list = storeProductListSchema.parse(
      (await call('GET', '/store/products?limit=100', undefined, null)).json(),
    );
    expect(list.items.find((item) => item.id === product.id)?.image).toEqual({
      url: image.url,
      copies: [],
      large: null,
      alt: 'Сукня спереду',
      variantId: null,
    });

    const [entry] = await database.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, image.id), eq(auditLog.action, 'product_image.added')));
    expect(entry).toMatchObject({
      entityType: 'product_image',
      requestId: response.headers['x-request-id'],
      changes: { key: { from: null, to: image.key }, productId: { from: null, to: product.id } },
    });
  });

  it('shows products without images with none', async () => {
    const product = await newProduct();
    const page = productDetailSchema.parse(
      (await call('GET', `/store/products/${product.slug}`, undefined, null)).json(),
    );
    expect(page.images).toEqual([]);
    const list = storeProductListSchema.parse(
      (await call('GET', '/store/products?limit=100', undefined, null)).json(),
    );
    expect(list.items.find((item) => item.id === product.id)?.image).toBeNull();
  });

  it('lets storage refuse files the form does not allow, storing nothing', async () => {
    const product = await newProduct();
    const cases: {
      form: ImageUpload;
      file: Uint8Array;
      overrides?: Record<string, string>;
      code: string;
    }[] = [
      {
        form: await uploadForm(product.id),
        file: file([], MAX_IMAGE_BYTES + 1),
        code: 'EntityTooLarge',
      },
      { form: await uploadForm(product.id), file: new Uint8Array(), code: 'EntityTooSmall' },
      {
        form: await uploadForm(product.id),
        file: HTML,
        overrides: { 'Content-Type': 'text/html' },
        code: 'AccessDenied',
      },
      {
        form: await uploadForm(product.id),
        file: PNG,
        overrides: { key: `products/${product.id}/chosen-by-the-browser.png` },
        code: 'AccessDenied',
      },
    ];
    for (const { form, file: body, overrides, code: expected } of cases) {
      const result = await postUpload(form, body, overrides);
      expect(result.status).toBeGreaterThanOrEqual(400);
      expect(result.code).toBe(expected);
      expect(await stored(form.key)).toBe(false);
    }
    expect(await stored(`products/${product.id}/chosen-by-the-browser.png`)).toBe(false);
  });

  it('accepts only the image types it can serve', async () => {
    const product = await newProduct();
    for (const contentType of ['image/gif', 'image/svg+xml', 'text/html']) {
      const response = await call('POST', `/admin/products/${product.id}/images/uploads`, {
        contentType,
      });
      expect(response.statusCode).toBe(400);
    }
    expect((await uploadForm(product.id, 'image/webp')).key).toMatch(/\.webp$/);
  });

  it('refuses an upload over an hour old, which the orphan sweep may be removing (#183 I7)', async () => {
    const product = await newProduct();
    const upload = await uploadForm(product.id, 'image/jpeg');
    await postUpload(upload, JPEG);
    // The file as storage would report it a minute past the limit. (Moving the clock instead
    // would skew the S3 client's request signing for the tests after this one.)
    // eslint-disable-next-line @typescript-eslint/unbound-method -- called below with the instance as `this`
    const head = S3ObjectStorage.prototype.head;
    const later = vi.spyOn(S3ObjectStorage.prototype, 'head').mockImplementation(async function (
      this: S3ObjectStorage,
      key: string,
    ) {
      const object = await head.call(this, key);
      const aged = new Date((object?.lastModified.getTime() ?? 0) - MAX_UPLOAD_AGE_MS - 60_000);
      return object && { ...object, lastModified: aged };
    });
    try {
      const response = await call('POST', `/admin/products/${product.id}/images`, {
        key: upload.key,
      });
      expect(response.statusCode).toBe(400);
      expect(fieldCodes(response)).toEqual(['upload_expired']);
    } finally {
      later.mockRestore();
    }
    expect(MAX_UPLOAD_AGE_MS).toBe(60 * 60 * 1000);
  });

  it('adds only files that were uploaded for this product and are what they claim', async () => {
    const product = await newProduct();
    const other = await newProduct();

    const foreign = await uploadForm(other.id);
    await postUpload(foreign, PNG);
    const wrongProduct = await call('POST', `/admin/products/${product.id}/images`, {
      key: foreign.key,
    });
    expect(wrongProduct.statusCode).toBe(400);
    expect(fieldCodes(wrongProduct)).toEqual(['foreign_key']);

    const never = await uploadForm(product.id);
    const missing = await call('POST', `/admin/products/${product.id}/images`, { key: never.key });
    expect(missing.statusCode).toBe(400);
    expect(fieldCodes(missing)).toEqual(['upload_missing']);

    // The form only fixes the declared type; the bytes are checked when adding, and the file
    // is deleted when they do not match.
    for (const [contentType, body] of [
      ['image/png', HTML],
      ['image/jpeg', PNG],
    ] as const) {
      const renamed = await uploadForm(product.id, contentType);
      expect((await postUpload(renamed, body)).status).toBe(204);
      const response = await call('POST', `/admin/products/${product.id}/images`, {
        key: renamed.key,
      });
      expect(response.statusCode).toBe(400);
      expect(fieldCodes(response)).toEqual(['not_an_image']);
      expect(await stored(renamed.key)).toBe(false);
    }

    const jpeg = await uploadForm(product.id, 'image/jpeg');
    await postUpload(jpeg, JPEG);
    const added = await call('POST', `/admin/products/${product.id}/images`, { key: jpeg.key });
    expect(added.statusCode).toBe(201);
    const addedKey = adminProductImageSchema.parse(added.json()).key;
    // Adding uses the upload up.
    const twice = await call('POST', `/admin/products/${product.id}/images`, { key: jpeg.key });
    expect(twice.statusCode).toBe(400);
    expect(fieldCodes(twice)).toEqual(['upload_missing']);
    // An image's own file is never taken as an upload (adding would delete it afterwards).
    const own = await call('POST', `/admin/products/${product.id}/images`, { key: addedKey });
    expect(own.statusCode).toBe(409);
    expect(code(own)).toBe('image_exists');
    expect(await stored(addedKey)).toBe(true);

    const garbage = await call('POST', `/admin/products/${product.id}/images`, {
      key: '../../etc/passwd',
    });
    expect(garbage.statusCode).toBe(400);

    const rows = await database.db
      .select()
      .from(productImages)
      .where(eq(productImages.productId, product.id));
    expect(rows.map((row) => row.s3Key)).toEqual([addedKey]);
  });

  it('keeps an added image as checked when its still-valid form uploads other bytes', async () => {
    const product = await newProduct();
    const form = await uploadForm(product.id);
    await postUpload(form, PNG);
    const added = await call('POST', `/admin/products/${product.id}/images`, { key: form.key });
    expect(added.statusCode).toBe(201);
    const image = adminProductImageSchema.parse(added.json());

    // Within the form's 10 minutes: the same form writes HTML claiming to be a PNG.
    expect((await postUpload(form, HTML)).status).toBe(204);

    const served = await fetch(image.url);
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(PNG);
    // And the replacement, added as an upload of its own, is checked like any other.
    const again = await call('POST', `/admin/products/${product.id}/images`, { key: form.key });
    expect(again.statusCode).toBe(400);
    expect(fieldCodes(again)).toEqual(['not_an_image']);
    expect(await stored(form.key)).toBe(false);
  });

  it('checks the copy it keeps, not the upload, which its form can still change (TO6 of #427)', async () => {
    const product = await newProduct();
    const form = await uploadForm(product.id);
    await postUpload(form, PNG);
    // eslint-disable-next-line @typescript-eslint/unbound-method -- called with its own `this` below
    const original = S3ObjectStorage.prototype.copy;
    const swapped = vi
      .spyOn(S3ObjectStorage.prototype, 'copy')
      .mockImplementationOnce(async function (this: S3ObjectStorage, from, to) {
        await postUpload(form, HTML);
        await original.call(this, from, to);
        await postUpload(form, PNG);
      });
    try {
      const response = await call('POST', `/admin/products/${product.id}/images`, {
        key: form.key,
      });
      expect(swapped).toHaveBeenCalledOnce();
      expect(response.statusCode).toBe(400);
      expect(fieldCodes(response)).toEqual(['not_an_image']);
    } finally {
      swapped.mockRestore();
    }
  });

  it('links an image to a variant of its own product only', async () => {
    const product = await newProduct();
    const other = await newProduct();
    const variantId = product.variants[1]?.id ?? '';
    const image = await addImage(product.id, { variantId });
    expect(image.variantId).toBe(variantId);

    const form = await uploadForm(product.id);
    await postUpload(form, PNG);
    const response = await call('POST', `/admin/products/${product.id}/images`, {
      key: form.key,
      variantId: other.variants[0]?.id,
    });
    expect(response.statusCode).toBe(400);
    expect(fieldCodes(response)).toEqual(['unknown_variant']);

    const page = productDetailSchema.parse(
      (await call('GET', `/store/products/${product.slug}`, undefined, null)).json(),
    );
    expect(page.images.map((shown) => shown.variantId)).toEqual([variantId]);
  });

  it('orders images, edits them with optimistic concurrency, and uses the first as the card', async () => {
    const product = await newProduct();
    const first = await addImage(product.id);
    const second = await addImage(product.id);
    expect([first.sortOrder, second.sortOrder]).toEqual([0, 1]);

    const unchanged = await call('PATCH', `/admin/product-images/${second.id}`, {
      version: 1,
      sortOrder: 1,
    });
    expect(adminProductImageSchema.parse(unchanged.json()).version).toBe(1);
    const auditedForSecond = await database.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, second.id));
    expect(auditedForSecond.map((row) => row.action)).toEqual(['product_image.added']);

    const moved = await call('PATCH', `/admin/product-images/${second.id}`, {
      version: 1,
      sortOrder: 0,
      alt: { uk: 'Ззаду' },
    });
    expect(moved.statusCode).toBe(200);
    expect(adminProductImageSchema.parse(moved.json())).toMatchObject({
      sortOrder: 0,
      alt: { uk: 'Ззаду' },
      version: 2,
    });
    // Same sort order: the earlier upload comes first, so move the first one down.
    await call('PATCH', `/admin/product-images/${first.id}`, { version: 1, sortOrder: 5 });

    const admin = adminProductSchema.parse(
      (await call('GET', `/admin/products/${product.id}`)).json(),
    );
    expect(admin.images.map((image) => image.id)).toEqual([second.id, first.id]);
    const list = storeProductListSchema.parse(
      (await call('GET', '/store/products?limit=100', undefined, null)).json(),
    );
    expect(list.items.find((item) => item.id === product.id)?.image?.url).toBe(second.url);

    const stale = await call('PATCH', `/admin/product-images/${second.id}`, {
      version: 1,
      alt: null,
    });
    expect(stale.statusCode).toBe(409);
    expect(code(stale)).toBe('stale_version');
    expect(stale.json()).toMatchObject({ currentVersion: 2 });

    const badVariant = await call('PATCH', `/admin/product-images/${second.id}`, {
      version: 2,
      variantId: (await newProduct()).variants[0]?.id,
    });
    expect(badVariant.statusCode).toBe(400);
    expect(fieldCodes(badVariant)).toEqual(['unknown_variant']);

    const [entry] = await database.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, second.id), eq(auditLog.action, 'product_image.updated')));
    expect(entry?.changes).toEqual({
      sortOrder: { from: 1, to: 0 },
      alt: { from: null, to: { uk: 'Ззаду' } },
    });
  });

  it('puts all the images in a new order at once, keeping their versions (#466)', async () => {
    const product = await newProduct();
    const other = await addImage((await newProduct()).id);
    const [a, b, c] = [
      await addImage(product.id),
      await addImage(product.id),
      await addImage(product.id),
    ];
    const order = (...ids: string[]) =>
      call('PUT', `/admin/products/${product.id}/images/order`, { ids });
    const placed = async () =>
      adminProductSchema
        .parse((await call('GET', `/admin/products/${product.id}`)).json())
        .images.map(({ id, version }) => [id, version]);

    const ordered = await order(c.id, b.id, a.id);
    expect(ordered.statusCode).toBe(200);
    const { items } = adminProductImageListSchema.parse(ordered.json());
    expect(items.map((image) => image.id)).toEqual([c.id, b.id, a.id]);
    const now = [c, b, a].map((image) => [image.id, 1]);
    expect(await placed()).toEqual(now);
    const audited = await database.db
      .select({ id: auditLog.entityId, changes: auditLog.changes })
      .from(auditLog)
      .where(
        and(
          inArray(auditLog.entityId, [a.id, b.id, c.id]),
          eq(auditLog.action, 'product_image.updated'),
        ),
      );
    // The middle one stayed where it was.
    expect(audited).toHaveLength(2);
    expect(audited).toContainEqual({ id: c.id, changes: { sortOrder: { from: 2, to: 0 } } });

    for (const ids of [
      [a.id, b.id],
      [a.id, b.id, other.id],
      [a.id, b.id, c.id, other.id],
    ]) {
      const refused = await order(...ids);
      expect(refused.statusCode).toBe(409);
      expect(code(refused)).toBe('images_changed');
    }
    expect((await order(a.id, b.id, a.id)).statusCode).toBe(400);
    expect(await placed()).toEqual(now);
    const gone = await call('PUT', `/admin/products/${randomUUID()}/images/order`, {
      ids: [a.id],
    });
    expect(gone.statusCode).toBe(404);
  });

  /** A smaller copy of the photo, as the worker leaves it (#648); its key. */
  async function smallerCopy(originalKey: string): Promise<string> {
    const key = photoSizeKey(originalKey, 160);
    await storage.client.send(
      new PutObjectCommand({ Bucket: storage.bucket, Key: key, Body: PNG }),
    );
    await database.db.insert(photoSizes).values({ originalKey, widths: [160] });
    return key;
  }

  it('gives the smaller copies wherever a photo is shown (#651)', async () => {
    const product = await newProduct();
    const image = await addImage(product.id);
    const copies = [
      { width: 160, url: `${storage.settings.ASSETS_BASE_URL}/${await smallerCopy(image.key)}` },
    ];
    // Another photo without copies does not borrow them.
    const other = await addImage(product.id);

    const page = productDetailSchema.parse(
      (await call('GET', `/store/products/${product.slug}`, undefined, null)).json(),
    );
    expect(page.images.map((it) => it.copies)).toEqual([copies, []]);
    const list = storeProductListSchema.parse(
      (await call('GET', '/store/products?limit=100', undefined, null)).json(),
    );
    expect(list.items.find((item) => item.id === product.id)?.image?.copies).toEqual(copies);
    // The category has no photo of its own and shows its newest product's.
    const shopCategories = storeCategoryListSchema.parse(
      (await call('GET', '/store/categories', undefined, null)).json(),
    );
    expect(shopCategories.items.find((item) => item.id === product.categoryId)).toMatchObject({
      imageUrl: image.url,
      imageCopies: copies,
    });
    const variantId = product.variants[0]?.id ?? '';
    const cart = await app.get(CatalogService).variantsForCart([variantId], 'uk');
    expect(cart.get(variantId)?.image).toMatchObject({ url: image.url, copies });

    const admin = adminProductSchema.parse(
      (await call('GET', `/admin/products/${product.id}`)).json(),
    );
    expect(admin.images.map((it) => it.copies)).toEqual([copies, []]);
    const rows = adminProductListSchema.parse(
      (await call('GET', '/admin/products?limit=100')).json(),
    );
    expect(rows.items.find((item) => item.id === product.id)).toMatchObject({
      imageUrl: image.url,
      imageCopies: copies,
    });
    const edited = await call('PATCH', `/admin/product-images/${image.id}`, {
      version: 1,
      alt: { uk: 'Льон' },
    });
    expect(adminProductImageSchema.parse(edited.json()).copies).toEqual(copies);
    const turned = await call('PUT', `/admin/products/${product.id}/images/order`, {
      ids: [other.id, image.id],
    });
    expect(adminProductImageListSchema.parse(turned.json()).items.map((it) => it.copies)).toEqual([
      [],
      copies,
    ]);
  });

  it('deletes the row, the file and its smaller copies', async () => {
    const product = await newProduct();
    const image = await addImage(product.id);
    const copy = await smallerCopy(image.key);
    expect(await stored(image.key)).toBe(true);
    expect(await stored(copy)).toBe(true);

    const stale = await call('DELETE', `/admin/product-images/${image.id}?version=2`);
    expect(stale.statusCode).toBe(409);
    expect(code(stale)).toBe('stale_version');

    const removed = await call('DELETE', `/admin/product-images/${image.id}?version=1`);
    expect(removed.statusCode).toBe(204);
    expect(await stored(image.key)).toBe(false);
    expect(await stored(copy)).toBe(false);
    expect(
      (await call('PATCH', `/admin/product-images/${image.id}`, { version: 1 })).statusCode,
    ).toBe(404);
    const admin = adminProductSchema.parse(
      (await call('GET', `/admin/products/${product.id}`)).json(),
    );
    expect(admin.images).toEqual([]);
    const [entry] = await database.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, image.id), eq(auditLog.action, 'product_image.deleted')));
    expect(entry?.changes).toEqual({ key: { from: image.key, to: null } });
  });

  it('keeps the images of a deleted variant, for the whole product', async () => {
    const product = await newProduct();
    const variant = product.variants[0];
    if (variant === undefined) throw new Error('No variant');
    const image = await addImage(product.id, { variantId: variant.id });
    const deleted = await call(
      'DELETE',
      `/admin/variants/${variant.id}?version=${String(variant.version)}`,
    );
    expect(deleted.statusCode).toBe(204);
    const admin = adminProductSchema.parse(
      (await call('GET', `/admin/products/${product.id}`)).json(),
    );
    expect(admin.images).toEqual([
      expect.objectContaining({ id: image.id, variantId: null, version: 2 }),
    ]);
    // The unlinking is audited like any other image change (#111).
    const entries = await database.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, image.id), eq(auditLog.action, 'product_image.updated')));
    expect(entries.map((entry) => entry.changes)).toEqual([
      { variantId: { from: variant.id, to: null } },
    ]);
  });

  it('refuses images of deleted products and unknown images', async () => {
    const product = await newProduct();
    const form = await uploadForm(product.id);
    await postUpload(form, PNG);
    await call('DELETE', `/admin/products/${product.id}?version=${String(product.version)}`);
    expect(
      (
        await call('POST', `/admin/products/${product.id}/images/uploads`, {
          contentType: 'image/png',
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await call('POST', `/admin/products/${product.id}/images`, { key: form.key })).statusCode,
    ).toBe(404);
    const unknown = '0196a3b0-0000-7000-8000-000000000000';
    expect(
      (await call('PATCH', `/admin/product-images/${unknown}`, { version: 1 })).statusCode,
    ).toBe(404);
    expect((await call('DELETE', `/admin/product-images/${unknown}?version=1`)).statusCode).toBe(
      404,
    );
  });

  it('answers 503 when storage is down, and saves nothing', async () => {
    const product = await newProduct();
    const form = await uploadForm(product.id);
    await postUpload(form, PNG);
    const response = await call(
      'POST',
      `/admin/products/${product.id}/images`,
      { key: form.key },
      staffToken,
      offline,
    );
    expect(response.statusCode).toBe(503);
    expect(code(response)).toBe('storage_unavailable');
    expect(response.headers['retry-after']).toBe('60');
    const rows = await database.db
      .select()
      .from(productImages)
      .where(eq(productImages.productId, product.id));
    expect(rows).toEqual([]);
  });

  it('still deletes the image when storage is down, leaving the file for the sweep', async () => {
    const product = await newProduct();
    const image = await addImage(product.id);
    const removed = await call(
      'DELETE',
      `/admin/product-images/${image.id}?version=1`,
      undefined,
      staffToken,
      offline,
    );
    expect(removed.statusCode).toBe(204);
    expect(await stored(image.key)).toBe(true);
    const rows = await database.db
      .select()
      .from(productImages)
      .where(eq(productImages.id, image.id));
    expect(rows).toEqual([]);
  });

  describe('access', () => {
    const routes = (productId: string, imageId: string) =>
      [
        ['POST', `/admin/products/${productId}/images/uploads`, { contentType: 'image/png' }],
        ['POST', `/admin/products/${productId}/images`, { key: `products/${productId}/x.png` }],
        ['PUT', `/admin/products/${productId}/images/order`, { ids: [imageId] }],
        ['PATCH', `/admin/product-images/${imageId}`, { version: 1 }],
        ['DELETE', `/admin/product-images/${imageId}?version=1`, undefined],
      ] as const;

    it('needs a session (401) and catalog:write (403); customers cannot touch images', async () => {
      const product = await newProduct();
      const image = await addImage(product.id);
      const customer = await tokenFor('customer');
      for (const [method, url, body] of routes(product.id, image.id)) {
        const anonymous = await call(method, url, body, null);
        expect(anonymous.statusCode, `${method} ${url}`).toBe(401);
        expect(code(anonymous)).toBe('unauthenticated');
        const forbidden = await call(method, url, body, customer);
        expect(forbidden.statusCode, `${method} ${url}`).toBe(403);
        expect(code(forbidden)).toBe('forbidden');
      }
      // Nothing changed.
      const admin = adminProductSchema.parse(
        (await call('GET', `/admin/products/${product.id}`)).json(),
      );
      expect(admin.images).toEqual([image]);
      expect(await stored(image.key)).toBe(true);
    });
  });

  describe('category images (#392)', () => {
    async function newCategory(): Promise<AdminCategory> {
      const response = await call('POST', '/admin/categories', { name: { uk: unique('Льон') } });
      return adminCategorySchema.parse(response.json());
    }

    async function upload(id: string, bytes = PNG): Promise<ImageUpload> {
      const response = await call('POST', `/admin/categories/${id}/image/uploads`, {
        contentType: 'image/png',
      });
      expect(response.statusCode).toBe(200);
      const form = imageUploadSchema.parse(response.json());
      expect((await postUpload(form, bytes)).status).toBe(204);
      return form;
    }

    async function setImage(category: AdminCategory): Promise<AdminCategory> {
      const form = await upload(category.id);
      const response = await call('PUT', `/admin/categories/${category.id}/image`, {
        version: category.version,
        key: form.key,
      });
      expect(response.statusCode).toBe(200);
      expect(await stored(form.key)).toBe(false);
      return adminCategorySchema.parse(response.json());
    }

    async function keyOf(id: string): Promise<string | null | undefined> {
      const [row] = await database.db
        .select({ key: categories.imageKey })
        .from(categories)
        .where(eq(categories.id, id));
      return row?.key;
    }

    it('sets, replaces and removes the image, deleting each old file', async () => {
      const category = await newCategory();
      expect(category.imageUrl).toBeNull();

      const first = await setImage(category);
      const firstKey = (await keyOf(category.id)) ?? '';
      expect(firstKey).toMatch(new RegExp(`^categories/${category.id}/[0-9a-f-]{36}\\.png$`));
      expect(first).toMatchObject({ version: 2 });
      expect(first.imageUrl?.endsWith(`/${firstKey}`)).toBe(true);
      expect((await fetch(first.imageUrl ?? '')).status).toBe(200);

      const firstCopy = await smallerCopy(firstKey);

      const second = await setImage(first);
      const secondKey = (await keyOf(category.id)) ?? '';
      const secondCopy = await smallerCopy(secondKey);
      const listed = adminCategoryListSchema.parse((await call('GET', '/admin/categories')).json());
      expect(listed.items.find((item) => item.id === category.id)?.imageCopies).toEqual([
        { width: 160, url: `${storage.settings.ASSETS_BASE_URL}/${secondCopy}` },
      ]);
      expect(second.imageCopies).toEqual([]);
      expect(await stored(firstCopy)).toBe(false);
      expect(second).toMatchObject({ version: 3 });
      expect(await stored(firstKey)).toBe(false);
      expect(await stored(secondKey)).toBe(true);

      const removed = await call('DELETE', `/admin/categories/${category.id}/image?version=3`);
      expect(removed.statusCode).toBe(200);
      expect(removed.json()).toMatchObject({ version: 4, imageUrl: null });
      expect(await stored(secondKey)).toBe(false);
      expect(await stored(secondCopy)).toBe(false);
      // Nothing left to remove: no new version.
      const again = await call('DELETE', `/admin/categories/${category.id}/image?version=4`);
      expect(again.json()).toMatchObject({ version: 4 });

      const audit = await database.db
        .select({ changes: auditLog.changes })
        .from(auditLog)
        .where(and(eq(auditLog.entityId, category.id), eq(auditLog.action, 'category.updated')));
      expect(audit.map((row) => row.changes)).toEqual(
        expect.arrayContaining([
          { image: { from: null, to: firstKey } },
          { image: { from: firstKey, to: secondKey } },
          { image: { from: secondKey, to: null } },
        ]),
      );
      expect(audit).toHaveLength(3);
    });

    it('refuses an old version, keeping the image and the upload', async () => {
      const category = await setImage(await newCategory());
      const key = (await keyOf(category.id)) ?? '';
      const form = await upload(category.id);
      const stale = await call('PUT', `/admin/categories/${category.id}/image`, {
        version: 1,
        key: form.key,
      });
      expect(stale.statusCode).toBe(409);
      expect(code(stale)).toBe('stale_version');
      expect(await keyOf(category.id)).toBe(key);
      expect(await stored(key)).toBe(true);
      expect(await stored(form.key)).toBe(true);
      const removal = await call('DELETE', `/admin/categories/${category.id}/image?version=1`);
      expect(removal.statusCode).toBe(409);
    });

    it("refuses another category's or a product's upload, and a file that is no image", async () => {
      const category = await newCategory();
      const other = await upload((await newCategory()).id);
      const product = await uploadForm((await newProduct()).id);
      for (const key of [other.key, product.key]) {
        const response = await call('PUT', `/admin/categories/${category.id}/image`, {
          version: 1,
          key,
        });
        expect(response.statusCode).toBe(400);
        expect(fieldCodes(response)).toEqual(['foreign_key']);
      }
      const html = await upload(category.id, HTML);
      const response = await call('PUT', `/admin/categories/${category.id}/image`, {
        version: 1,
        key: html.key,
      });
      expect(fieldCodes(response)).toEqual(['not_an_image']);
      expect(await stored(html.key)).toBe(false);
      expect(await keyOf(category.id)).toBeNull();
    });

    it('deletes the file with the category', async () => {
      const category = await setImage(await newCategory());
      const key = (await keyOf(category.id)) ?? '';
      const copy = await smallerCopy(key);
      const response = await call('DELETE', `/admin/categories/${category.id}?version=2`);
      expect(await stored(copy)).toBe(false);
      expect(response.statusCode).toBe(204);
      expect(await keyOf(category.id)).toBeNull();
      expect(await stored(key)).toBe(false);
      const form = await call('POST', `/admin/categories/${category.id}/image/uploads`, {
        contentType: 'image/png',
      });
      expect(form.statusCode).toBe(404);
    });

    it('is for staff only, and answers 503 while storage is down', async () => {
      const category = await newCategory();
      const customer = await tokenFor('customer');
      const key = `categories/${category.id}/${category.id}.png`;
      const calls: [Method, string, Record<string, unknown> | undefined][] = [
        ['POST', `/admin/categories/${category.id}/image/uploads`, { contentType: 'image/png' }],
        ['PUT', `/admin/categories/${category.id}/image`, { version: 1, key }],
        ['DELETE', `/admin/categories/${category.id}/image?version=1`, undefined],
      ];
      for (const [method, url, body] of calls) {
        expect((await call(method, url, body, null)).statusCode).toBe(401);
        expect((await call(method, url, body, customer)).statusCode).toBe(403);
      }
      const down = await call(
        'PUT',
        `/admin/categories/${category.id}/image`,
        { version: 1, key },
        staffToken,
        offline,
      );
      expect(down.statusCode).toBe(503);
      expect(await keyOf(category.id)).toBeNull();
    });
  });

  describe('images in texts (#636)', () => {
    const confirm = (key: string, size: Record<string, unknown> = {}) =>
      call('POST', '/admin/text-images', { key, width: 1200, height: 800, ...size });

    async function textUpload(bytes = PNG): Promise<ImageUpload> {
      const response = await call('POST', '/admin/text-images/uploads', {
        contentType: 'image/png',
      });
      expect(response.statusCode).toBe(200);
      const form = imageUploadSchema.parse(response.json());
      expect((await postUpload(form, bytes)).status).toBe(204);
      return form;
    }

    async function textImage(): Promise<string> {
      const response = await confirm((await textUpload()).key);
      expect(response.statusCode).toBe(201);
      return textImageSchema.parse(response.json()).key;
    }

    it('are uploaded, confirmed and named with their size', async () => {
      const form = await textUpload();
      const response = await confirm(form.key);
      const { key, url } = textImageSchema.parse(response.json());
      expect(key).toMatch(/^texts\/[0-9a-f-]{36}-1200x800\.png$/);
      expect((await fetch(url)).status).toBe(200);
      // The form can still write to the upload, so the text gets a copy (ADR 0015).
      expect(await stored(form.key)).toBe(false);
      expect(code(await confirm(form.key))).toBe('validation_error');
    });

    it('may be 1 MiB, which storage itself enforces', async () => {
      const form = await textUpload(file([0x89, 0x50, 0x4e, 0x47], MAX_TEXT_IMAGE_BYTES));
      expect(form.maxBytes).toBe(MAX_TEXT_IMAGE_BYTES);
      expect(await postUpload(form, new Uint8Array(MAX_TEXT_IMAGE_BYTES + 1))).toEqual({
        status: 400,
        code: 'EntityTooLarge',
      });
    });

    it('must be images, of a size a page can show, uploaded for a text', async () => {
      const fake = await textUpload(HTML);
      expect((await confirm(fake.key)).statusCode).toBe(400);
      expect(await stored(fake.key)).toBe(false);
      const { key } = await textUpload();
      expect((await confirm(key, { width: 1201 })).statusCode).toBe(400);
      expect((await confirm(key, { height: 0 })).statusCode).toBe(400);
      const forProduct = await uploadForm((await newProduct()).id);
      expect((await confirm(forProduct.key)).statusCode).toBe(400);
    });

    it('are for staff only', async () => {
      const customer = await tokenFor('customer');
      for (const [url, body] of [
        ['/admin/text-images/uploads', { contentType: 'image/png' }],
        ['/admin/text-images', { key: 'x' }],
      ] as const) {
        expect((await call('POST', url, body, null)).statusCode, url).toBe(401);
        expect((await call('POST', url, body, customer)).statusCode, url).toBe(403);
      }
    });

    it('are saved in a text only while their files are there', async () => {
      const key = await textImage();
      const gone = `texts/${randomUUID()}-10x10.png`;
      const { id } = await newProduct();
      const save = (version: number, uk: string, en?: string, on = app) =>
        call(
          'PATCH',
          `/admin/products/${id}`,
          { version, description: { uk, en } },
          staffToken,
          on,
        );

      const refused = await save(1, 'Опис', `![Льон](${gone})`);
      expect(refused.statusCode).toBe(400);
      expect(validationProblemSchema.parse(refused.json()).errors).toMatchObject([
        { pointer: '/description/en', code: 'image_missing' },
      ]);
      expect((await save(1, `![Льон](${key})`)).statusCode).toBe(200);
      // Storage is asked only about new images: its outage must not stop other changes.
      expect((await save(2, `Новий опис\n\n![Льон](${key})`, undefined, offline)).statusCode).toBe(
        200,
      );
      expect((await save(3, `![Льон](${gone})`, undefined, offline)).statusCode).toBe(503);

      const added = { name: { uk: unique('Льон') }, description: { uk: `![Льон](${gone})` } };
      expect((await call('POST', '/admin/categories', added)).statusCode).toBe(400);
      expect(
        (
          await call('PATCH', `/admin/categories/${categoryId}`, {
            version: 1,
            description: added.description,
          })
        ).statusCode,
      ).toBe(400);
      const product = await call('POST', '/admin/products', {
        ...added,
        categoryId,
        variants: [{ sku: unique('IMG'), price: { amount: 100, currency: 'UAH' }, attributes: {} }],
      });
      expect(product.statusCode).toBe(400);
    });
  });
});
