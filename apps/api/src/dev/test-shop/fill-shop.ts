import {
  addImageRequestSchema,
  createCategoryRequestSchema,
  createProductRequestSchema,
  setCategoryImageRequestSchema,
} from '@shop/contracts';

import type { AdminImagesService } from '../../catalog/admin-images.service.js';
import type { AdminCategoriesService } from '../../catalog/admin-categories.service.js';
import type { AdminProductsService } from '../../catalog/admin-products.service.js';
import type { ObjectStorage } from '../../platform/storage/object-storage.js';
import { draw } from './draw.js';
import type { Picture } from './draw.js';
import type { TestShop } from './make-shop.js';

export interface ShopServices {
  readonly categories: Pick<
    AdminCategoriesService,
    'create' | 'createImageUpload' | 'list' | 'setImage'
  >;
  readonly products: Pick<AdminProductsService, 'create' | 'list' | 'setStock'>;
  /** Left out: a shop without photos. */
  readonly photos?: {
    readonly images: Pick<AdminImagesService, 'add' | 'createUpload'>;
    readonly storage: Pick<ObjectStorage, 'list' | 'write'>;
  };
}

/** This shop is not one to fill; nothing was changed. */
export class SeedRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SeedRefusedError';
  }
}

/** Before anything is made, so that a refusal leaves the shop as it was. */
async function assertCanFill({ categories, products, photos }: ShopServices): Promise<void> {
  const existing = await Promise.all([categories.list(), products.list({ limit: 1 })]);
  if (existing.some(({ items }) => items.length > 0))
    throw new SeedRefusedError(
      'This shop already has products or categories. The seed fills only an empty one.',
    );
  if (photos === undefined) return;
  // Photos without a product are another shop's, and this one's image sweep would delete them.
  let used = false;
  try {
    for await (const page of photos.storage.list('products/')) {
      used = page.length > 0;
      if (used) break;
    }
  } catch (error) {
    // Local storage makes the bucket with the first file.
    if (error instanceof Error && error.name === 'NoSuchBucket') return;
    throw new SeedRefusedError(
      'The photo storage does not answer. Start it with `pnpm infra:up`, or use --no-photos.',
    );
  }
  if (used)
    throw new SeedRefusedError(
      'This photo storage already has photos, maybe of another shop. Give the test shop a bucket of its own (S3_BUCKET).',
    );
}

const CONTENT_TYPE = 'image/webp';

async function toWebp(picture: Picture): Promise<Uint8Array> {
  // Loaded when needed, as in `photo-sizes.ts`: a native module.
  const { default: sharp } = await import('sharp');
  return sharp(Buffer.from(draw(picture)))
    .webp({ quality: 82 })
    .toBuffer();
}

const CONTEXT = { actorId: null, requestId: 'command:seed-shop' };

/**
 * Enters the shop as staff would, one after the other: through the same checks as the admin, and
 * with the last product the newest. Answers with each variant's ID by its SKU.
 */
export async function fillShop(
  shop: TestShop,
  services: ShopServices,
  onProgress: (done: number) => void = () => undefined,
): Promise<ReadonlyMap<string, string>> {
  await assertCanFill(services);
  const { categories, products, photos } = services;

  const variantIds = new Map<string, string>();
  const ids = new Map<string, string>();
  const idOf = (slug: string) => {
    const id = ids.get(slug);
    if (id === undefined) throw new Error(`No category ${slug} yet`);
    return id;
  };
  for (const { parent, request, picture } of shop.categories) {
    const parentId = parent === null ? null : idOf(parent);
    const created = await categories.create(
      createCategoryRequestSchema.parse({ ...request, parentId }),
      CONTEXT,
    );
    ids.set(request.slug, created.id);
    if (photos === undefined) continue;
    // As in the admin: ask for a key, put the file there, then name it.
    const { key } = await categories.createImageUpload(created.id, { contentType: CONTENT_TYPE });
    await photos.storage.write(key, await toWebp(picture), CONTENT_TYPE);
    const image = setCategoryImageRequestSchema.parse({ version: created.version, key });
    await categories.setImage(created.id, image, CONTEXT);
  }
  for (const [index, { category, request, stock, photos: pictures }] of shop.products.entries()) {
    const created = await products.create(
      createProductRequestSchema.parse({ ...request, categoryId: idOf(category) }),
      CONTEXT,
    );
    const stockBySku = new Map(request.variants.map(({ sku }, at) => [sku, stock[at] ?? 0]));
    for (const variant of created.variants) {
      variantIds.set(variant.sku, variant.id);
      const available = stockBySku.get(variant.sku) ?? 0;
      if (available === 0) continue;
      const { version } = variant.stock;
      await products.setStock(variant.id, { available, version, reason: 'received' }, CONTEXT);
    }
    if (photos !== undefined) {
      const files = await Promise.all(pictures.map(({ picture }) => toWebp(picture)));
      for (const [at, file] of files.entries()) {
        const { key } = await photos.images.createUpload(created.id, { contentType: CONTENT_TYPE });
        await photos.storage.write(key, file, CONTENT_TYPE);
        const variantId = created.variants.find(({ sku }) => sku === pictures[at]?.sku)?.id;
        const image = addImageRequestSchema.parse({ key, alt: pictures[at]?.alt, variantId });
        await photos.images.add(created.id, image, CONTEXT);
      }
    }
    onProgress(index + 1);
  }
  return variantIds;
}
