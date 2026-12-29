import { createCategoryRequestSchema, createProductRequestSchema } from '@shop/contracts';

import type { AdminCategoriesService } from '../../catalog/admin-categories.service.js';
import type { AdminProductsService } from '../../catalog/admin-products.service.js';
import type { TestShop } from './make-shop.js';

export interface ShopServices {
  readonly categories: Pick<AdminCategoriesService, 'create' | 'list'>;
  readonly products: Pick<AdminProductsService, 'create' | 'list' | 'setStock'>;
}

/** The shop has something in it already; nothing was changed. */
export class ShopNotEmptyError extends Error {
  constructor() {
    super('This shop already has products or categories. The seed fills only an empty one.');
    this.name = 'ShopNotEmptyError';
  }
}

const CONTEXT = { actorId: null, requestId: 'command:seed-shop' };

/**
 * Enters the shop as staff would, one after the other: through the same checks as the admin, and
 * with the last product the newest.
 */
export async function fillShop(
  shop: TestShop,
  { categories, products }: ShopServices,
  onProgress: (done: number) => void = () => undefined,
): Promise<void> {
  const existing = await Promise.all([categories.list(), products.list({ limit: 1 })]);
  if (existing.some(({ items }) => items.length > 0)) throw new ShopNotEmptyError();

  const ids = new Map<string, string>();
  const idOf = (slug: string) => {
    const id = ids.get(slug);
    if (id === undefined) throw new Error(`No category ${slug} yet`);
    return id;
  };
  for (const { parent, request } of shop.categories) {
    const parentId = parent === null ? null : idOf(parent);
    const created = await categories.create(
      createCategoryRequestSchema.parse({ ...request, parentId }),
      CONTEXT,
    );
    ids.set(request.slug, created.id);
  }
  for (const [index, { category, request, stock }] of shop.products.entries()) {
    const created = await products.create(
      createProductRequestSchema.parse({ ...request, categoryId: idOf(category) }),
      CONTEXT,
    );
    const stockBySku = new Map(request.variants.map(({ sku }, at) => [sku, stock[at] ?? 0]));
    for (const variant of created.variants) {
      const available = stockBySku.get(variant.sku) ?? 0;
      if (available === 0) continue;
      const { version } = variant.stock;
      await products.setStock(variant.id, { available, version, reason: 'received' }, CONTEXT);
    }
    onProgress(index + 1);
  }
}
