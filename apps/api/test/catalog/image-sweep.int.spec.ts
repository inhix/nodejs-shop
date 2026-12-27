import { randomUUID } from 'node:crypto';

import { HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { categories, productImages, products } from '../../src/catalog/catalog.schema.js';
import { ImageSweepJob } from '../../src/catalog/image-sweep.job.js';
import type { ObjectStorage } from '../../src/platform/storage/object-storage.js';
import { S3ObjectStorage } from '../../src/platform/storage/s3-object-storage.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { startStorage } from '../support/storage.js';
import type { TestStorage } from '../support/storage.js';

const DAY_MS = 24 * 60 * 60 * 1000;

describe('image sweep (real Postgres, real S3 emulator)', () => {
  let database: MigratedDatabase;
  let storage: TestStorage;
  let objects: S3ObjectStorage;
  let job: ImageSweepJob;
  let categoryId: string;

  beforeAll(async () => {
    [database, storage] = await Promise.all([createTestDatabase(), startStorage()]);
    objects = new S3ObjectStorage(storage.settings);
    job = new ImageSweepJob(database.db, objects);
    const [category] = await database.db
      .insert(categories)
      .values({ slug: `cat-${randomUUID()}`, name: { uk: 'Фото' } })
      .returning({ id: categories.id });
    categoryId = category?.id ?? '';
  });

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    objects.close();
    await Promise.all([database.stop(), storage.stop()]);
  });

  async function product(deletedDaysAgo?: number): Promise<string> {
    const [row] = await database.db
      .insert(products)
      .values({
        categoryId,
        slug: `p-${randomUUID()}`,
        name: { uk: 'Кеди' },
        ...(deletedDaysAgo === undefined
          ? {}
          : { deletedAt: new Date(Date.now() - deletedDaysAgo * DAY_MS) }),
      })
      .returning({ id: products.id });
    return row?.id ?? '';
  }

  async function file(key: string): Promise<string> {
    await storage.client.send(
      new PutObjectCommand({
        Bucket: storage.bucket,
        Key: key,
        Body: new Uint8Array([0xff, 0xd8, 0xff]),
        ContentType: 'image/jpeg',
      }),
    );
    return key;
  }

  /** A file with its image row, for `productId`. */
  async function image(productId: string): Promise<string> {
    const key = await file(`products/${productId}/${randomUUID()}.jpg`);
    await database.db.insert(productImages).values({ productId, s3Key: key });
    return key;
  }

  async function exists(key: string): Promise<boolean> {
    try {
      await storage.client.send(new HeadObjectCommand({ Bucket: storage.bucket, Key: key }));
      return true;
    } catch {
      return false;
    }
  }

  async function rowsOf(productId: string) {
    return database.db
      .select({ key: productImages.s3Key })
      .from(productImages)
      .where(eq(productImages.productId, productId));
  }

  const inTwoDays = () => new Date(Date.now() + 2 * DAY_MS);

  it('keeps every file younger than a day, used or not', async () => {
    const live = await product();
    const used = await image(live);
    const fresh = await file(`products/${live}/${randomUUID()}.png`);

    await job.sweep(new Date());

    expect(await exists(used)).toBe(true);
    expect(await exists(fresh)).toBe(true);
  });

  it('removes old unused files, and keeps used ones and files outside products/', async () => {
    const live = await product();
    const used = await image(live);
    const neverAdded = await file(`products/${live}/${randomUUID()}.webp`);
    const elsewhere = await file(`exports/${randomUUID()}.csv`);

    await job.sweep(inTwoDays());

    expect(await exists(used)).toBe(true);
    expect(await exists(neverAdded)).toBe(false);
    expect(await exists(elsewhere)).toBe(true);
    expect(await rowsOf(live)).toEqual([{ key: used }]);
  });

  it('looks for images inside texts, in every language, and removes the others (#636)', async () => {
    const textImage = () => file(`texts/${randomUUID()}-1200x800.jpg`);
    const shown = (key: string) => `Льон\n\n![Сукня](${key})\n\nБавовна`;
    const [inCategory, inEnglish, twice, justDeleted, longDeleted, unused] = await Promise.all(
      Array.from({ length: 6 }, textImage),
    );
    const upload = await file(`texts/${randomUUID()}.jpg`);
    const write = (id: string, uk: string, en?: string) =>
      database.db
        .update(products)
        .set({ description: { uk, ...(en !== undefined && { en }) } })
        .where(eq(products.id, id));
    await database.db
      .update(categories)
      .set({ description: { uk: `${shown(inCategory ?? '')}\n\n${shown(twice ?? '')}` } })
      .where(eq(categories.id, categoryId));
    await write(await product(), 'Без фото', shown(inEnglish ?? ''));
    await write(await product(), shown(twice ?? ''));
    await write(await product(5), shown(justDeleted ?? ''));
    await write(await product(40), shown(longDeleted ?? ''));

    await job.sweep(new Date());
    expect(await exists(unused ?? '')).toBe(true);

    await job.sweep(inTwoDays());
    for (const key of [inCategory, inEnglish, twice, justDeleted]) {
      expect(await exists(key ?? ''), key).toBe(true);
    }
    for (const key of [longDeleted, unused, upload]) {
      expect(await exists(key ?? ''), key).toBe(false);
    }
  });

  it("keeps a category's image and removes its unused uploads (#392)", async () => {
    const used = await file(`categories/${categoryId}/${randomUUID()}.jpg`);
    const neverAdded = await file(`categories/${categoryId}/${randomUUID()}.jpg`);
    await database.db
      .update(categories)
      .set({ imageKey: used })
      .where(eq(categories.id, categoryId));

    await job.sweep(inTwoDays());

    expect(await exists(used)).toBe(true);
    expect(await exists(neverAdded)).toBe(false);
  });

  it('removes images of products deleted over 30 days ago, rows and files', async () => {
    const longGone = await product(31);
    const recentlyGone = await product(10);
    const oldImages = [await image(longGone), await image(longGone)];
    const recentImage = await image(recentlyGone);

    await job.sweep(inTwoDays());

    expect(await rowsOf(longGone)).toEqual([]);
    for (const key of oldImages) expect(await exists(key)).toBe(false);
    expect(await rowsOf(recentlyGone)).toEqual([{ key: recentImage }]);
    expect(await exists(recentImage)).toBe(true);
    // The product itself stays: orders refer to it.
    const [kept] = await database.db.select().from(products).where(eq(products.id, longGone));
    expect(kept?.deletedAt).not.toBeNull();
  });

  // Over 2,000 S3 calls: on a loaded machine they outlast the 30 s default, and the sweep then
  // runs on into the next test (#185 PR 11).
  it('pages through more files than one listing holds', { timeout: 180_000 }, async () => {
    const live = await product();
    // S3 lists at most 1,000 keys per page.
    const keys = await Promise.all(
      Array.from({ length: 1_050 }, () => file(`products/${live}/${randomUUID()}.jpg`)),
    );

    await job.sweep(inTwoDays());

    const left = await Promise.all(keys.slice(0, 20).concat(keys.slice(-20)).map(exists));
    expect(left.every((present) => !present)).toBe(true);
  });

  // A literal day, not ORPHAN_AGE_MS: the test pins the value (upload forms last 10 minutes).
  it('keeps an unused file just under a day old, and removes it just over (#183 TI4)', async () => {
    const live = await product();
    const unused = await file(`products/${live}/${randomUUID()}.jpg`);

    await job.sweep(new Date(Date.now() + DAY_MS - 60 * 60_000));
    expect(await exists(unused)).toBe(true);

    await job.sweep(new Date(Date.now() + DAY_MS + 60 * 60_000));
    expect(await exists(unused)).toBe(false);
  });

  it('keeps images of a product deleted 29 days ago, and removes them after 30 (#183 TI4)', async () => {
    const gone = await product(29);
    const key = await image(gone);

    await job.sweep(new Date());
    expect(await rowsOf(gone)).toEqual([{ key }]);

    await job.sweep(inTwoDays());
    expect(await rowsOf(gone)).toEqual([]);
    expect(await exists(key)).toBe(false);
  });

  it('keeps a file attached while the sweep was deciding (#183 I7)', async () => {
    const live = await product();
    // Listed in key order: the first is deleted, and meanwhile staff attach the second.
    const [first, second] = [
      await file(`products/${live}/a-${randomUUID()}.jpg`),
      await file(`products/${live}/b-${randomUUID()}.jpg`),
    ];
    const racing = new ImageSweepJob(database.db, {
      ...bound(objects),
      delete: async (key: string) => {
        if (key === first) {
          await database.db.insert(productImages).values({ productId: live, s3Key: second });
        }
        await objects.delete(key);
      },
    });

    await racing.sweep(inTwoDays());

    expect(await exists(first)).toBe(false);
    expect(await exists(second)).toBe(true);
  });

  it('goes on after a file it cannot delete, and finds it again next time (#183 TI6)', async () => {
    const live = await product();
    const [stuck, next] = [
      await file(`products/${live}/a-${randomUUID()}.jpg`),
      await file(`products/${live}/b-${randomUUID()}.jpg`),
    ];
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const failing = new ImageSweepJob(database.db, {
      ...bound(objects),
      delete: (key: string) =>
        key === stuck ? Promise.reject(new Error('storage down')) : objects.delete(key),
    });

    await failing.sweep(inTwoDays());

    expect(await exists(stuck)).toBe(true);
    expect(await exists(next)).toBe(false);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ key: stuck }),
      'Could not delete an unused image file',
    );
    await job.sweep(inTwoDays());
    expect(await exists(stuck)).toBe(false);
  });

  it('a second run finds nothing more to do', async () => {
    const live = await product();
    const used = await image(live);
    await job.sweep(inTwoDays());
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);

    await job.sweep(inTwoDays());

    expect(log).not.toHaveBeenCalled();
    expect(await exists(used)).toBe(true);
  });
});

/** The storage's methods, bound, so a test can replace one and keep the rest. */
function bound(storage: ObjectStorage): ObjectStorage {
  return {
    presignUpload: storage.presignUpload.bind(storage),
    head: storage.head.bind(storage),
    read: storage.read.bind(storage),
    write: storage.write.bind(storage),
    readStart: storage.readStart.bind(storage),
    list: storage.list.bind(storage),
    copy: storage.copy.bind(storage),
    delete: storage.delete.bind(storage),
    publicUrl: storage.publicUrl.bind(storage),
  };
}
