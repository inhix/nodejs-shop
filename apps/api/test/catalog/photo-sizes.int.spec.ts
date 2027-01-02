import { randomUUID } from 'node:crypto';

import { Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { UnrecoverableError } from 'bullmq';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  categories,
  photoSizes,
  productImages,
  products,
} from '../../src/catalog/catalog.schema.js';
import { ImageSweepJob } from '../../src/catalog/image-sweep.job.js';
import { ImageUploadsService } from '../../src/catalog/image-uploads.service.js';
import { PhotoSizesJob } from '../../src/catalog/photo-sizes.job.js';
import {
  emailPhotoKey,
  PHOTO_SIZES_VERSION,
  photoLinks,
  photoSizeKey,
} from '../../src/catalog/photo-sizes.js';
import type { ObjectStorage } from '../../src/platform/storage/object-storage.js';
import { S3ObjectStorage } from '../../src/platform/storage/s3-object-storage.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { startStorage } from '../support/storage.js';
import type { TestStorage } from '../support/storage.js';

const DAY_MS = 24 * 60 * 60 * 1000;

describe('smaller photo sizes (real Postgres, real S3 emulator, #648)', () => {
  let database: MigratedDatabase;
  let storage: TestStorage;
  let objects: S3ObjectStorage;
  let job: PhotoSizesJob;
  let picture: Buffer;
  let categoryId: string;
  let productId: string;

  beforeAll(async () => {
    [database, storage] = await Promise.all([createTestDatabase(), startStorage()]);
    objects = new S3ObjectStorage(storage.settings);
    job = new PhotoSizesJob(database.db, objects);
    picture = await sharp({ create: { width: 900, height: 600, channels: 3, background: 'red' } })
      .jpeg()
      .toBuffer();
  });

  beforeEach(async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { db } = database;
    await db.delete(photoSizes);
    await db.delete(productImages);
    await db.delete(products);
    await db.delete(categories);
    const [category] = await db
      .insert(categories)
      .values({ slug: 'photos', name: { uk: 'Фото' } })
      .returning({ id: categories.id });
    categoryId = category?.id ?? '';
    const [product] = await db
      .insert(products)
      .values({ categoryId, slug: 'fabric', name: { uk: 'Тканина' } })
      .returning({ id: products.id });
    productId = product?.id ?? '';
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    objects.close();
    await Promise.all([database.stop(), storage.stop()]);
  });

  async function productPhoto(content: Uint8Array | undefined = picture): Promise<string> {
    const key = `products/${productId}/${randomUUID()}.jpg`;
    await objects.write(key, content, 'image/jpeg');
    await database.db.insert(productImages).values({ productId, s3Key: key });
    return key;
  }

  async function categoryPhoto(content = picture): Promise<string> {
    const key = `categories/${categoryId}/${randomUUID()}.jpg`;
    await objects.write(key, content, 'image/jpeg');
    await database.db
      .update(categories)
      .set({ imageKey: key })
      .where(eq(categories.id, categoryId));
    return key;
  }

  async function widthsOf(key: string): Promise<number[] | undefined> {
    const [row] = await database.db
      .select({ widths: photoSizes.widths })
      .from(photoSizes)
      .where(eq(photoSizes.originalKey, key));
    return row?.widths;
  }

  const copies = (key: string) => [160, 400, 600].map((width) => photoSizeKey(key, width));
  const exist = (keys: string[]) =>
    Promise.all(keys.map(async (key) => (await objects.head(key)) !== undefined));

  it("makes them for products' and categories' photos, as customers load them", async () => {
    const keys = [await productPhoto(), await categoryPhoto()];

    await job.handle();

    for (const key of keys) {
      expect(await widthsOf(key)).toEqual([160, 400, 600]);
      const response = await fetch(objects.publicUrl(photoSizeKey(key, 400)));
      expect(response.headers.get('content-type')).toBe('image/webp');
      expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
      const made = await sharp(await response.arrayBuffer()).metadata();
      expect([made.format, made.width, made.height]).toEqual(['webp', 600, 400]);
      expect(await objects.read(key)).toEqual(new Uint8Array(picture));
    }
  });

  it('makes the one for emails of products’ photos only (ADR 0062)', async () => {
    const [product, category] = [await productPhoto(), await categoryPhoto()];
    await job.handle();
    const response = await fetch(objects.publicUrl(emailPhotoKey(product)));
    expect(response.headers.get('content-type')).toBe('image/jpeg');
    expect(await exist([emailPhotoKey(category)])).toEqual([false]);
    const rows = await database.db.select().from(photoSizes);
    expect(new Map(rows.map((row) => [row.originalKey, row.emailCopy]))).toEqual(
      new Map([
        [product, true],
        [category, false],
      ]),
    );
  });

  it('makes each only once', async () => {
    await productPhoto();
    await job.handle();
    const write = vi.spyOn(objects, 'write');
    await job.handle();
    expect(write).not.toHaveBeenCalled();
  });

  it('tells about a photo it cannot read once, and still makes the others', async () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const good = await productPhoto();
    const damaged = await productPhoto(Buffer.from('not a photo'));
    const missing = await productPhoto();
    await objects.delete(missing);

    await expect(job.handle()).rejects.toThrow(UnrecoverableError);
    await expect(job.handle()).resolves.toBeUndefined();

    expect(await widthsOf(good)).toEqual([160, 400, 600]);
    expect(await widthsOf(damaged)).toEqual([]);
    expect(await widthsOf(missing)).toEqual([]);
    const named = error.mock.calls.map(([details]) => (details as { key: string }).key);
    expect(named.sort()).toEqual([damaged, missing].sort());
  });

  it('never opens a photo again that stopped the worker, and tells staff once (#686 B1)', async () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const [deadly, other] = [await productPhoto(), await productPhoto()];
    const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);
    await database.db
      .insert(photoSizes)
      .values({ originalKey: deadly, widths: [], startedAt: minutesAgo(5) });

    // Another worker may still be busy with it.
    await job.handle();
    expect(error).not.toHaveBeenCalled();
    expect(await widthsOf(other)).toEqual([160, 400, 600]);

    await database.db
      .update(photoSizes)
      .set({ startedAt: minutesAgo(11) })
      .where(eq(photoSizes.originalKey, deadly));
    await expect(job.handle()).rejects.toThrow(UnrecoverableError);
    await expect(job.handle()).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledExactlyOnceWith({ key: deadly }, expect.any(String));
    expect(await widthsOf(deadly)).toEqual([]);
  });

  it('notes a photo before it opens it', async () => {
    const key = await productPhoto();
    const read = objects.read.bind(objects);
    let noted: unknown;
    vi.spyOn(objects, 'read').mockImplementation(async (asked) => {
      [noted] = await database.db.select().from(photoSizes).where(eq(photoSizes.originalKey, key));
      return read(asked);
    });
    await job.handle();
    expect(noted).toMatchObject({ widths: [], startedAt: expect.any(Date) as Date });
    const [done] = await database.db.select().from(photoSizes);
    expect(done).toMatchObject({ widths: [160, 400, 600], startedAt: null });
  });

  it('says nothing about a photo deleted while the job ran (#686 B4)', async () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const key = await productPhoto();
    const read = objects.read.bind(objects);
    vi.spyOn(objects, 'read').mockImplementation(async (asked) => {
      await database.db.delete(productImages).where(eq(productImages.s3Key, key));
      await objects.delete(key);
      return read(asked);
    });
    await job.handle();
    expect(error).not.toHaveBeenCalled();
    expect(await widthsOf(key)).toBeUndefined();
  });

  it('begins no photo after a minute, and leaves the rest to the next run', async () => {
    const keys = [await productPhoto(), await productPhoto()];
    const read = objects.read.bind(objects);
    const now = Date.now();
    vi.spyOn(objects, 'read').mockImplementationOnce((asked) => {
      vi.spyOn(Date, 'now').mockReturnValue(now + 61_000);
      return read(asked);
    });
    await job.handle();
    const made = async () => (await Promise.all(keys.map(widthsOf))).filter(Boolean).length;
    expect(await made()).toBe(1);
    await job.handle();
    expect(await made()).toBe(2);
  });

  it('waits when storage is down: nothing is recorded, the next run makes them', async () => {
    const key = await productPhoto();
    const down = vi.spyOn(objects, 'write').mockRejectedValue(new Error('storage is down'));
    await expect(job.handle()).rejects.toThrow('storage is down');
    expect(await widthsOf(key)).toBeUndefined();

    down.mockRestore();
    await job.handle();
    expect(await widthsOf(key)).toEqual([160, 400, 600]);
  });

  describe('the large copy (#715)', () => {
    let big: Buffer;
    const FRAMES = [160, 400, 800, 1200];

    beforeAll(async () => {
      big = await sharp({ create: { width: 2600, height: 3000, channels: 3, background: 'red' } })
        .jpeg()
        .toBuffer();
    });

    /** A photo whose copies were made before there was a large one. */
    async function olderPhoto(): Promise<string> {
      const key = await productPhoto(big);
      await database.db.insert(photoSizes).values({ originalKey: key, widths: FRAMES, version: 1 });
      return key;
    }

    it("is made of products' photos only, and given apart from the copies for the frames", async () => {
      const [product, category] = [await productPhoto(big), await categoryPhoto(big)];
      await job.handle();

      const linkOf = await photoLinks(database.db, objects, [product, category]);
      expect(linkOf(product).copies.map(({ width }) => width)).toEqual(FRAMES);
      expect(linkOf(product).large).toEqual({
        width: 2400,
        url: objects.publicUrl(photoSizeKey(product, 2400)),
      });
      expect((await fetch(linkOf(product).large?.url ?? '')).status).toBe(200);
      expect(linkOf(category).large).toBeNull();
    });

    it('comes to photos that have the older copies, once', async () => {
      const key = await olderPhoto();
      const read = objects.read.bind(objects);
      let meanwhile: number[] | undefined;
      const opened = vi.spyOn(objects, 'read').mockImplementation(async (asked) => {
        meanwhile = await widthsOf(key);
        return read(asked);
      });
      await job.handle();
      await job.handle();

      expect(meanwhile).toEqual(FRAMES);
      expect(await widthsOf(key)).toEqual([...FRAMES, 2400]);
      expect(opened).toHaveBeenCalledOnce();
    });

    it('leaves the older copies in use when storage is down, and tries again', async () => {
      const key = await olderPhoto();
      const down = vi.spyOn(objects, 'write').mockRejectedValue(new Error('storage is down'));
      await expect(job.handle()).rejects.toThrow('storage is down');
      expect(await widthsOf(key)).toEqual(FRAMES);

      down.mockRestore();
      await job.handle();
      expect(await widthsOf(key)).toEqual([...FRAMES, 2400]);
    });

    it('leaves them in use, without another try, when the original cannot be read', async () => {
      vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const key = await olderPhoto();
      await objects.delete(key);
      await expect(job.handle()).rejects.toThrow(UnrecoverableError);
      await expect(job.handle()).resolves.toBeUndefined();
      const [row] = await database.db.select().from(photoSizes);
      expect(row).toMatchObject({ widths: FRAMES, startedAt: null, version: PHOTO_SIZES_VERSION });
    });
  });

  it('deletes the copies with their photo', async () => {
    const [gone, kept] = [await productPhoto(), await productPhoto()];
    await job.handle();

    await new ImageUploadsService(database.db, objects).deletePhoto(gone);

    expect(await exist([emailPhotoKey(gone), emailPhotoKey(kept)])).toEqual([false, true]);
    expect(await exist([gone, ...copies(gone)])).toEqual([false, false, false, false]);
    expect(await widthsOf(gone)).toBeUndefined();
    expect(await exist([kept, ...copies(kept)])).toEqual([true, true, true, true]);
  });

  it('the nightly sweep keeps the copies of photos in use and removes the others', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const used = [await productPhoto(), await categoryPhoto()];
    const gone = await productPhoto();
    await job.handle();
    // Deleted while its copies were being made: they and their row stayed behind.
    await database.db.delete(productImages).where(eq(productImages.s3Key, gone));
    const sweep = new ImageSweepJob(database.db, objects satisfies ObjectStorage);

    await sweep.sweep(new Date());
    expect(await widthsOf(gone)).toEqual([160, 400, 600]);

    await sweep.sweep(new Date(Date.now() + 2 * DAY_MS));
    expect(await exist([gone, ...copies(gone)])).toEqual([false, false, false, false]);
    expect(await widthsOf(gone)).toBeUndefined();
    const ofProducts = [emailPhotoKey(gone), emailPhotoKey(used[0] ?? '')];
    expect(await exist(ofProducts)).toEqual([false, true]);
    for (const key of used) {
      expect(await exist([key, ...copies(key)])).toEqual([true, true, true, true]);
      expect(await widthsOf(key)).toEqual([160, 400, 600]);
    }
  });
});
