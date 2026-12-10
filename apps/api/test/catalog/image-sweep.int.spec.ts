import { randomUUID } from 'node:crypto';

import { HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { categories, productImages, products } from '../../src/catalog/catalog.schema.js';
import { ImageSweepJob } from '../../src/catalog/image-sweep.job.js';
import { S3ObjectStorage } from '../../src/platform/storage/s3-object-storage.js';
import { startMigratedDatabase } from '../support/postgres.js';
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
    [database, storage] = await Promise.all([startMigratedDatabase(), startStorage()]);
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

  it('pages through more files than one listing holds', async () => {
    const live = await product();
    // S3 lists at most 1,000 keys per page.
    const keys = await Promise.all(
      Array.from({ length: 1_050 }, () => file(`products/${live}/${randomUUID()}.jpg`)),
    );

    await job.sweep(inTwoDays());

    const left = await Promise.all(keys.slice(0, 20).concat(keys.slice(-20)).map(exists));
    expect(left.every((present) => !present)).toBe(true);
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
