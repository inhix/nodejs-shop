import { Inject, Injectable } from '@nestjs/common';
import type {
  Locale,
  LocalizedText,
  Measure,
  Money,
  ProductImage,
  VariantAttributes,
} from '@shop/contracts';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database, DbExecutor } from '../database/drizzle.js';
import { OBJECT_STORAGE } from '../platform/storage/object-storage.js';
import type { ObjectStorage } from '../platform/storage/object-storage.js';
import { categories, productImages, products, productVariants } from './catalog.schema.js';
import { notFound } from './editing.js';
import { productHasOrHadSlug } from './old-slugs.js';
import { CURRENT_PRICE } from './sale-price.js';
import { samplePriceOf } from './sample-price.js';
import { photoLinks } from './photo-sizes.js';
import { resolveText, toStoreImage } from './store-catalog.service.js';

/** A variant as other modules see it: enough to show it in a cart and to price it. */
export interface CatalogVariant {
  readonly variantId: string;
  readonly productId: string;
  readonly productSlug: string;
  /** The product's name, in the requested language. */
  readonly name: string;
  readonly sku: string;
  readonly attributes: VariantAttributes;
  /** The current price for one quantity: a piece, or 10 cm of fabric. */
  readonly price: Money;
  /** How it is counted, and the minimum and step of a line (ADR 0032). */
  readonly measure: Measure;
  readonly minQuantity: number;
  readonly quantityStep: number;
  /** What a sample of it costs (ADR 0034); `null` when its product has none. */
  readonly samplePrice: Money | null;
  /** The variant's own picture if it has one, otherwise the product's first. */
  readonly image: ProductImage | null;
  /**
   * Whether it can be bought now: the product is active, and neither it, its category nor the
   * variant is deleted. Stock is separate (InventoryService).
   */
  readonly buyable: boolean;
}

/** A variant as an order records it: every language of its name, its price now. */
export interface OrderableVariant {
  readonly variantId: string;
  readonly productName: LocalizedText;
  readonly sku: string;
  readonly attributes: VariantAttributes;
  readonly price: Money;
  readonly measure: Measure;
  readonly minQuantity: number;
  readonly quantityStep: number;
  /** What a sample of it costs (ADR 0034); `null` when its product has none. */
  readonly samplePrice: Money | null;
  readonly buyable: boolean;
}

/** A variant as staff's reports name it (#493). */
export interface StaffVariant {
  readonly productId: string;
  /** Ukrainian. */
  readonly productName: string;
  readonly productDeleted: boolean;
  readonly sku: string;
  readonly attributes: VariantAttributes;
  readonly minQuantity: number;
  readonly measure: Measure;
  readonly buyable: boolean;
}

/** Active product, and nothing deleted: the product, its category, the variant. */
function isBuyable(row: {
  productStatus: string;
  productDeletedAt: Date | null;
  variantDeletedAt: Date | null;
  categoryDeletedAt: Date | null;
}): boolean {
  return (
    row.productStatus === 'active' &&
    row.productDeletedAt === null &&
    row.variantDeletedAt === null &&
    row.categoryDeletedAt === null
  );
}

/** What customers see of `products` joined with `categories`. */
const ON_SALE = and(
  eq(products.status, 'active'),
  isNull(products.deletedAt),
  isNull(categories.deletedAt),
);

/**
 * What other modules may read from the catalog (ADR 0001): the cart and checkout. They
 * never read catalog tables themselves.
 */
@Injectable()
export class CatalogService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  /**
   * The variants with these IDs, by ID, deleted or not on sale included (with `buyable` false),
   * so a cart can still show what is no longer on sale. An unknown ID is simply absent. Inside a
   * transaction, pass it as `executor`.
   */
  async variantsForCart(
    variantIds: readonly string[],
    locale: Locale,
    executor: DbExecutor = this.db,
  ): Promise<ReadonlyMap<string, CatalogVariant>> {
    if (variantIds.length === 0) return new Map();
    const rows = await this.variantRows(variantIds, executor);
    const images = await this.imagesFor(
      rows.map((row) => row.productId),
      executor,
    );
    const linkOf = await photoLinks(
      executor,
      this.storage,
      [...images.values()].flat().map((image) => image.s3Key),
    );

    return new Map(
      rows.map((row) => {
        const productImagesList = images.get(row.productId) ?? [];
        const image =
          productImagesList.find((candidate) => candidate.variantId === row.variantId) ??
          productImagesList[0];
        const variant: CatalogVariant = {
          variantId: row.variantId,
          productId: row.productId,
          productSlug: row.productSlug,
          name: resolveText(row.name, locale),
          sku: row.sku,
          attributes: row.attributes,
          price: { amount: row.priceAmount, currency: row.currency },
          measure: row.measure,
          minQuantity: row.minQuantity,
          quantityStep: row.quantityStep,
          samplePrice: samplePriceOf(row.samplePriceAmount),
          image: image === undefined ? null : toStoreImage(image, linkOf, locale),
          buyable: isBuyable(row),
        };
        return [row.variantId, variant];
      }),
    );
  }

  /**
   * The variants with these IDs as an order records them (#167): the product's name in every
   * language (the order is read later in either), the SKU, attributes and current price, and
   * whether it can be bought now. An unknown ID is simply absent.
   */
  async variantsForOrder(
    variantIds: readonly string[],
    executor: DbExecutor = this.db,
    options: { readonly lockForShare?: boolean } = {},
  ): Promise<ReadonlyMap<string, OrderableVariant>> {
    if (variantIds.length === 0) return new Map();
    // Checkout keeps what it read until it commits (#198 L15): a staff edit of these variants,
    // their products or categories (taking one off sale, say) waits for the order, not after.
    const query = this.variantRows(variantIds, executor);
    const rows = options.lockForShare === true ? await query.for('share') : await query;
    return new Map(
      rows.map((row) => [
        row.variantId,
        {
          variantId: row.variantId,
          productName: row.name,
          sku: row.sku,
          attributes: row.attributes,
          price: { amount: row.priceAmount, currency: row.currency },
          measure: row.measure,
          minQuantity: row.minQuantity,
          quantityStep: row.quantityStep,
          samplePrice: samplePriceOf(row.samplePriceAmount),
          buyable: isBuyable(row),
        },
      ]),
    );
  }

  /** The variants with these IDs, deleted ones included, by ID; an unknown ID is absent. */
  async variantsForStaff(
    variantIds: readonly string[],
  ): Promise<ReadonlyMap<string, StaffVariant>> {
    if (variantIds.length === 0) return new Map();
    const rows = await this.variantRows(variantIds);
    return new Map(
      rows.map((row) => [
        row.variantId,
        {
          productId: row.productId,
          productName: resolveText(row.name, 'uk'),
          productDeleted: row.productDeletedAt !== null,
          sku: row.sku,
          attributes: row.attributes,
          minQuantity: row.minQuantity,
          measure: row.measure,
          buyable: isBuyable(row),
        },
      ]),
    );
  }

  /** The product customers see at this address, now or before (#626); 404 when there is none. */
  async idOnSale(slug: string): Promise<string> {
    const [row] = await this.db
      .select({ id: products.id })
      .from(products)
      .innerJoin(categories, eq(categories.id, products.categoryId))
      .where(and(productHasOrHadSlug(slug), ON_SALE));
    if (row === undefined) throw notFound('product');
    return row.id;
  }

  /** Those of these products that customers see, by name. */
  async productsOnSale(
    productIds: readonly string[],
    locale: Locale,
  ): Promise<{ id: string; slug: string; name: string }[]> {
    if (productIds.length === 0) return [];
    const rows = await this.db
      .select({ id: products.id, slug: products.slug, name: products.name })
      .from(products)
      .innerJoin(categories, eq(categories.id, products.categoryId))
      .where(and(inArray(products.id, [...productIds]), ON_SALE))
      .orderBy(asc(products.id));
    return rows.map(({ id, slug, name }) => ({ id, slug, name: resolveText(name, locale) }));
  }

  /** These products by ID, deleted ones included, with their Ukrainian name. */
  async productsForStaff(
    productIds: readonly string[],
  ): Promise<ReadonlyMap<string, { slug: string; name: string }>> {
    if (productIds.length === 0) return new Map();
    const rows = await this.db
      .select({ id: products.id, slug: products.slug, name: products.name })
      .from(products)
      .where(inArray(products.id, [...new Set(productIds)]));
    return new Map(rows.map(({ id, slug, name }) => [id, { slug, name: name.uk }]));
  }

  /** Every variant the product has or had: somebody may have bought a deleted one. */
  async variantIdsOf(productId: string): Promise<string[]> {
    const rows = await this.db
      .select({ id: productVariants.id })
      .from(productVariants)
      .where(eq(productVariants.productId, productId));
    return rows.map(({ id }) => id);
  }

  private variantRows(variantIds: readonly string[], executor: DbExecutor = this.db) {
    return executor
      .select({
        variantId: productVariants.id,
        productId: products.id,
        productSlug: products.slug,
        name: products.name,
        sku: productVariants.sku,
        attributes: productVariants.attributes,
        priceAmount: CURRENT_PRICE,
        currency: productVariants.currency,
        measure: productVariants.measure,
        minQuantity: productVariants.minQuantity,
        quantityStep: productVariants.quantityStep,
        samplePriceAmount: products.samplePriceAmount,
        productStatus: products.status,
        productDeletedAt: products.deletedAt,
        variantDeletedAt: productVariants.deletedAt,
        categoryDeletedAt: categories.deletedAt,
      })
      .from(productVariants)
      .innerJoin(products, eq(products.id, productVariants.productId))
      .innerJoin(categories, eq(categories.id, products.categoryId))
      .where(inArray(productVariants.id, [...variantIds]));
  }

  /** Each product's images in display order. A cart holds at most 50 lines, so this stays small. */
  private async imagesFor(productIds: readonly string[], executor: DbExecutor) {
    const byProduct = new Map<
      string,
      { s3Key: string; alt: LocalizedText | null; variantId: string | null }[]
    >();
    if (productIds.length === 0) return byProduct;
    const rows = await executor
      .select({
        productId: productImages.productId,
        s3Key: productImages.s3Key,
        alt: productImages.alt,
        variantId: productImages.variantId,
      })
      .from(productImages)
      .where(inArray(productImages.productId, [...new Set(productIds)]))
      .orderBy(asc(productImages.productId), asc(productImages.sortOrder), asc(productImages.id));
    for (const row of rows) {
      const list = byProduct.get(row.productId) ?? [];
      list.push(row);
      byProduct.set(row.productId, list);
    }
    return byProduct;
  }
}
