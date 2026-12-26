import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { categories, productImages, products } from '../../src/catalog/catalog.schema.js';
import { cleanPhotos } from '../../src/catalog/clean-photos.js';
import { S3ObjectStorage } from '../../src/platform/storage/s3-object-storage.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { startStorage } from '../support/storage.js';
import type { TestStorage } from '../support/storage.js';

const SECRET = 'GPS 50.45N 30.52E';
const START = Buffer.from([0xff, 0xd8]);
const PICTURE = Buffer.from([0xff, 0xda, 0, 2, 1, 2, 3, 0xff, 0xd9]);
const COMMENT = Buffer.concat([
  Buffer.from([0xff, 0xfe, 0, SECRET.length + 2]),
  Buffer.from(SECRET),
]);
const CLEAN = Buffer.concat([START, PICTURE]);
const DIRTY = Buffer.concat([START, COMMENT, PICTURE]);

describe('cleaning stored photos (real Postgres, real S3 emulator, #601)', () => {
  let database: MigratedDatabase;
  let storage: TestStorage;
  let objects: S3ObjectStorage;

  beforeAll(async () => {
    [database, storage] = await Promise.all([createTestDatabase(), startStorage()]);
    objects = new S3ObjectStorage(storage.settings);
  });

  afterAll(async () => {
    objects.close();
    await Promise.all([database.stop(), storage.stop()]);
  });

  it("cleans products' and categories' photos in place, once, and names those it cannot", async () => {
    const { db } = database;
    const key = (folder: string) => `${folder}/${randomUUID()}/${randomUUID()}.jpg`;
    const ofCategory = key('categories');
    const [category] = await db
      .insert(categories)
      .values({ slug: 'photos', name: { uk: 'Фото' }, imageKey: ofCategory })
      .returning({ id: categories.id });
    // A deleted product's photos stay public until the sweep.
    const [product] = await db
      .insert(products)
      .values({
        categoryId: category?.id ?? '',
        slug: 'fabric',
        name: { uk: 'Тканина' },
        deletedAt: new Date(),
      })
      .returning({ id: products.id });
    const [dirty, clean, damaged, missing] = [1, 2, 3, 4].map(() => key('products')) as [
      string,
      string,
      string,
      string,
    ];
    await db
      .insert(productImages)
      .values(
        [dirty, clean, damaged, missing].map((s3Key) => ({ productId: product?.id ?? '', s3Key })),
      );
    await Promise.all([
      objects.write(ofCategory, DIRTY, 'image/jpeg'),
      objects.write(dirty, DIRTY, 'image/jpeg'),
      objects.write(clean, CLEAN, 'image/jpeg'),
      objects.write(damaged, Buffer.from('not a photo'), 'image/jpeg'),
    ]);

    const first = await cleanPhotos(db, objects);
    expect(first).toMatchObject({ cleaned: 2, alreadyClean: 1 });
    expect([...first.failed].sort()).toEqual([damaged, missing].sort());

    // As a customer downloads them.
    for (const cleaned of [ofCategory, dirty]) {
      const response = await fetch(objects.publicUrl(cleaned));
      expect(response.headers.get('content-type')).toBe('image/jpeg');
      expect(Buffer.from(await response.arrayBuffer())).toEqual(CLEAN);
    }
    expect(await cleanPhotos(db, objects)).toMatchObject({ cleaned: 0, alreadyClean: 3 });
  });
});
