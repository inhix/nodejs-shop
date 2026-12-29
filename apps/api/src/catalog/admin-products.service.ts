import { Inject, Injectable } from '@nestjs/common';
import type {
  ColorFamily,
  AdminProduct,
  AdminProductList,
  AdminProductListQuery,
  AdminProductSummary,
  AdminVariant,
  CreateProductRequest,
  UpdateProductRequest,
  UpdateVariantRequest,
  SetStockRequest,
  Stock,
  Measure,
  Money,
  VariantAttributes,
  VariantInput,
  VariantStock,
} from '@shop/contracts';
import { MIN_OFF_STEP_MESSAGE, minFitsStep, pricePerMetre, pricePerStep } from '@shop/contracts';
import { and, asc, desc, eq, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { z } from 'zod';

import { DRIZZLE } from '../database/database.module.js';
import type { Database, DbExecutor, Transaction } from '../database/drizzle.js';
import { isUniqueViolation } from '../database/errors.js';
import { decodeCursor, encodeCursor } from '../http/cursor.js';
import { ValidationProblemException } from '../http/validation.js';
import { InventoryService, NO_STOCK } from '../inventory/inventory.service.js';
import { AuditService } from '../platform/audit/audit.service.js';
import type { AuditContext } from '../platform/audit/audit.service.js';
import { OutboxService } from '../platform/outbox/outbox.service.js';
import { OBJECT_STORAGE } from '../platform/storage/object-storage.js';
import type { ObjectStorage } from '../platform/storage/object-storage.js';
import { BackInStockService } from './back-in-stock.service.js';
import { writeCatalogChanged } from './catalog.events.js';
import { categories, productImages, products, productVariants } from './catalog.schema.js';
import { categoryScope } from './category-summaries.js';
import {
  adminDetailsOf,
  assertDetailsFitMeasure,
  storedDetails,
  withoutGroup,
  writeDetails,
} from './product-details.js';
import {
  canonicalJson,
  changedFields,
  conflict,
  notFound,
  slugRequired,
  staleVersion,
  unknownCategory,
} from './editing.js';
import { firstImages, imagesOf, toAdminImages } from './images.js';
import { imageFields, photoLinks } from './photo-sizes.js';
import {
  haveSale,
  saleBeside,
  saleColumns,
  storedSale,
  storedSaleOf,
  toVariantSale,
} from './sale-price.js';
import { samplePriceOf } from './sample-price.js';
import { rememberProductSlug } from './old-slugs.js';
import { TextImagesService } from './text-images.service.js';
import { slugify } from './slug.js';

const PRODUCT_COLUMNS = {
  id: products.id,
  categoryId: products.categoryId,
  slug: products.slug,
  name: products.name,
  description: products.description,
  seoTitle: products.seoTitle,
  seoDescription: products.seoDescription,
  status: products.status,
  samplePriceAmount: products.samplePriceAmount,
  version: products.version,
  createdAt: products.createdAt,
  updatedAt: products.updatedAt,
};

const VARIANT_COLUMNS = {
  id: productVariants.id,
  productId: productVariants.productId,
  sku: productVariants.sku,
  priceAmount: productVariants.priceAmount,
  currency: productVariants.currency,
  salePriceAmount: productVariants.salePriceAmount,
  saleStartsOn: productVariants.saleStartsOn,
  saleEndsOn: productVariants.saleEndsOn,
  attributes: productVariants.attributes,
  measure: productVariants.measure,
  minQuantity: productVariants.minQuantity,
  quantityStep: productVariants.quantityStep,
  colorFamilies: productVariants.colorFamilies,
  swatchHex: productVariants.swatchHex,
  version: productVariants.version,
  createdAt: productVariants.createdAt,
  updatedAt: productVariants.updatedAt,
};

type ProductRow = Omit<
  AdminProduct,
  'details' | 'samplePrice' | 'variants' | 'images' | 'createdAt' | 'updatedAt'
> & {
  samplePriceAmount: number | null;
  createdAt: Date;
  updatedAt: Date;
};

interface VariantRow {
  id: string;
  productId: string;
  sku: string;
  priceAmount: number;
  currency: string;
  salePriceAmount: number | null;
  saleStartsOn: string | null;
  saleEndsOn: string | null;
  attributes: VariantAttributes;
  measure: Measure;
  minQuantity: number;
  quantityStep: number;
  colorFamilies: ColorFamily[];
  swatchHex: string | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

/** Products are listed newest first; UUIDv7 IDs sort by creation, so the ID is the cursor. */
const cursorSchema = z.strictObject({ id: z.uuid() });

function toAdminVariant(row: VariantRow, stock: Stock, waiting: number): AdminVariant {
  return {
    id: row.id,
    productId: row.productId,
    sku: row.sku,
    price: { amount: row.priceAmount, currency: row.currency },
    measure: row.measure,
    minQuantity: row.minQuantity,
    quantityStep: row.quantityStep,
    pricePerMetre:
      row.measure === 'length'
        ? { amount: pricePerMetre(row.priceAmount), currency: row.currency }
        : null,
    sale: toVariantSale(row),
    attributes: row.attributes,
    colorFamilies: row.colorFamilies,
    swatchHex: row.swatchHex,
    stock,
    waiting,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The product's own fields, as both the list and the product answer them. */
function toProductFields<T extends ProductRow>({
  samplePriceAmount,
  createdAt,
  updatedAt,
  ...row
}: T) {
  return {
    ...row,
    samplePrice: samplePriceOf(samplePriceAmount),
    createdAt: createdAt.toISOString(),
    updatedAt: updatedAt.toISOString(),
  };
}

function toAdminProduct(
  row: ProductRow,
  details: AdminProduct['details'],
  variants: readonly VariantRow[],
  stock: ReadonlyMap<string, Stock>,
  waiting: ReadonlyMap<string, number>,
  images: AdminProduct['images'],
): AdminProduct {
  return {
    ...toProductFields(row),
    details,
    variants: variants.map((variant) =>
      toAdminVariant(variant, stockOf(stock, variant.id), waiting.get(variant.id) ?? 0),
    ),
    images,
  };
}

function stockOf(stock: ReadonlyMap<string, Stock>, variantId: string): Stock {
  return stock.get(variantId) ?? NO_STOCK;
}

/** What a row in the list says about a product's variants (#454). All share one measure. */
function variantTotals(
  variants: readonly VariantRow[],
  stock: ReadonlyMap<string, Stock>,
): Pick<AdminProductSummary, 'variantCount' | 'measure' | 'price' | 'stock'> {
  const [cheapest, ...others] = variants
    .map((variant) => toAdminVariant(variant, stockOf(stock, variant.id), 0))
    .sort((a, b) => a.price.amount - b.price.amount);
  if (cheapest === undefined) throw new Error('A product has no variants');
  const all = [cheapest, ...others];
  const dearest = all.at(-1) ?? cheapest;
  return {
    variantCount: all.length,
    measure: cheapest.measure,
    price: {
      from: cheapest.pricePerMetre ?? cheapest.price,
      to: dearest.pricePerMetre ?? dearest.price,
    },
    stock: {
      available: all.reduce((sum, variant) => sum + variant.stock.available, 0),
      soldOutVariants: all.filter((variant) => variant.stock.available < variant.minQuantity)
        .length,
    },
  };
}

/** `%`, `_` and `\` in a search are literal characters, not wildcards. */
function likePattern(text: string): string {
  return `%${text.replaceAll(/[\\%_]/g, (character) => `\\${character}`)}%`;
}

/** What a product with these variants, new or gone, changes in the shop. */
const kindOf = (variants: readonly VariantRow[]) => (haveSale(variants) ? 'sale' : 'product');

/** The products a list's filter finds, without the deleted ones. */
export function productFilter({
  categoryId,
  status,
  q,
  untranslated,
}: Omit<AdminProductListQuery, 'cursor' | 'limit'>): SQL | undefined {
  const pattern = q === undefined ? undefined : likePattern(q);
  // The subqueries name the outer columns as "products"."id" on purpose: Drizzle renders
  // `${products.id}` here as a bare "id", which inside the subquery means the variant's id.
  return and(
    isNull(products.deletedAt),
    categoryId === undefined
      ? undefined
      : sql`${products.categoryId} IN (${categoryScope(categoryId)})`,
    status === undefined ? undefined : eq(products.status, status),
    untranslated === undefined ? undefined : sql`${products.name} ->> ${untranslated} IS NULL`,
    pattern === undefined
      ? undefined
      : or(
          sql`EXISTS (
            SELECT 1 FROM jsonb_each_text("products"."name") AS names (language, name)
            WHERE names.name ILIKE ${pattern}
          )`,
          sql`EXISTS (
            SELECT 1 FROM ${productVariants} v
            WHERE v.product_id = "products"."id" AND v.deleted_at IS NULL
              AND v.sku ILIKE ${pattern}
          )`,
        ),
  );
}

function duplicateVariant() {
  return conflict(
    'duplicate_variant',
    'Another variant of this product already has exactly these attributes.',
  );
}

/** Throws 409 when two of the attribute sets are the same, ignoring key order. */
function assertDistinct(attributeSets: readonly VariantAttributes[]): void {
  const seen = new Set<string>();
  for (const attributes of attributeSets) {
    const key = canonicalJson(attributes);
    if (seen.has(key)) throw duplicateVariant();
    seen.add(key);
  }
}

/**
 * 400 at the repeated variant when one new product repeats a SKU. Without this the database
 * answers 409 `sku_taken`, "another variant already uses this SKU", which points staff at a
 * different product (#111).
 */
function assertUniqueSkus(skus: readonly string[]): void {
  const seen = new Set<string>();
  for (const [index, sku] of skus.entries()) {
    if (seen.has(sku)) {
      throw new ValidationProblemException([
        {
          in: 'body',
          pointer: `/variants/${String(index)}/sku`,
          code: 'duplicate_sku',
          detail: 'Another variant of this product has the same SKU.',
        },
      ]);
    }
    seen.add(sku);
  }
}

/** Unique-constraint violations as the API's 409s. */
async function orConflict<T>(write: Promise<T>): Promise<T> {
  try {
    return await write;
  } catch (error) {
    if (isUniqueViolation(error, 'products_slug_unique')) {
      throw conflict('slug_taken', 'Another product already uses this slug, or once did.');
    }
    if (isUniqueViolation(error, 'product_variants_sku_unique')) {
      throw conflict('sku_taken', 'Another variant already uses this SKU, or once did.');
    }
    throw error;
  }
}

/**
 * The row for a new variant. Fabric's price per metre is stored per 10 cm, its quantity of one
 * (ADR 0032); the input schema already made it a multiple of 10 kopiykas.
 */
function variantValues(productId: string, input: VariantInput, pointer = '') {
  const priceAmount =
    input.measure === 'length' ? pricePerStep(input.pricePerMetre.amount) : input.price.amount;
  const common = {
    productId,
    sku: input.sku,
    attributes: input.attributes,
    colorFamilies: input.colorFamilies,
    swatchHex: input.swatchHex,
    priceAmount,
    ...saleColumns(
      saleBeside(priceAmount, storedSale(input.measure, input.sale, `${pointer}/sale`)),
    ),
  };
  return input.measure === 'length'
    ? {
        ...common,
        measure: input.measure,
        currency: input.pricePerMetre.currency,
        minQuantity: input.minQuantity,
        quantityStep: input.quantityStep,
      }
    : {
        ...common,
        measure: input.measure,
        currency: input.price.currency,
      };
}

/** 400 at the first variant of a new product whose measure differs from the first's. */
function assertOneMeasure(variants: readonly VariantInput[]): void {
  const first = variants[0]?.measure;
  for (const [index, variant] of variants.entries()) {
    if (variant.measure !== first) {
      throw new ValidationProblemException([
        {
          in: 'body',
          pointer: `/variants/${String(index)}/measure`,
          code: 'mixed_measures',
          detail: "A product's variants share one measure: all pieces or all fabric by length.",
        },
      ]);
    }
  }
}

/** 400 for a sample price on a product sold by the piece (ADR 0034). */
function assertSamplesFitMeasure(measure: Measure, samplePrice: Money | null): void {
  if (measure === 'length' || samplePrice === null) return;
  throw new ValidationProblemException([
    {
      in: 'body',
      pointer: '/samplePrice',
      code: 'not_sold_by_length',
      detail: 'Only fabric sold by length has samples.',
    },
  ]);
}

/** 400 for the fields that belong to the other measure in a variant edit. */
function assertFieldsFitMeasure(measure: Measure, request: UpdateVariantRequest): void {
  const misplaced =
    measure === 'length'
      ? (['price'] as const).filter((field) => request[field] !== undefined)
      : (['pricePerMetre', 'minQuantity', 'quantityStep'] as const).filter(
          (field) => request[field] !== undefined,
        );
  if (misplaced.length === 0) return;
  throw new ValidationProblemException(
    misplaced.map((field) => ({
      in: 'body' as const,
      pointer: `/${field}`,
      code: measure === 'length' ? 'use_price_per_metre' : 'not_sold_by_length',
      detail:
        measure === 'length'
          ? 'Fabric sold by length is priced per metre (pricePerMetre).'
          : 'Only fabric sold by length has a price per metre, a minimum and a step.',
    })),
  );
}

/**
 * 400 for a minimum that is not a multiple of the step, with what the edit leaves as it is
 * (#425 N9). Only for an edit of either: a fabric saved before the rule may still change its
 * price, SKU or colours.
 */
function assertMinFitsStep(current: VariantRow, request: UpdateVariantRequest): void {
  if (request.minQuantity === undefined && request.quantityStep === undefined) return;
  const minQuantity = request.minQuantity ?? current.minQuantity;
  if (minFitsStep(minQuantity, request.quantityStep ?? current.quantityStep)) return;
  throw new ValidationProblemException([
    { in: 'body', pointer: '/minQuantity', code: 'custom', detail: MIN_OFF_STEP_MESSAGE },
  ]);
}

/**
 * Staff management of products and variants (#73). Variant writes lock the product row first,
 * then the variant, so the "no duplicate attributes" and "at least one variant" rules hold
 * under concurrency and two writes can never deadlock. Creating or moving a product holds the
 * category `FOR SHARE`, so a category being deleted at the same moment either sees the product
 * (and refuses) or is seen as deleted (and the product is refused).
 */
@Injectable()
export class AdminProductsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(InventoryService) private readonly inventory: InventoryService,
    @Inject(BackInStockService) private readonly backInStock: BackInStockService,
    @Inject(TextImagesService) private readonly textImages: TextImagesService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  /** The product with its variants, their stock (one inventory query for all), and images. */
  private async productResponse(
    product: ProductRow,
    variants: readonly VariantRow[],
    executor: DbExecutor,
  ): Promise<AdminProduct> {
    const ids = variants.map((variant) => variant.id);
    const stock = await this.inventory.stockFor(ids, executor);
    const waiting = await this.backInStock.waitingFor(ids, executor);
    const images = await imagesOf(executor, product.id);
    return toAdminProduct(
      product,
      await adminDetailsOf(executor, product.id),
      variants,
      stock,
      waiting,
      await toAdminImages(executor, this.storage, images),
    );
  }

  private async variantResponse(variant: VariantRow, executor: DbExecutor): Promise<AdminVariant> {
    const stock = await this.inventory.stockFor([variant.id], executor);
    const waiting = await this.backInStock.waitingFor([variant.id], executor);
    return toAdminVariant(variant, stockOf(stock, variant.id), waiting.get(variant.id) ?? 0);
  }

  async list(query: AdminProductListQuery): Promise<AdminProductList> {
    const after =
      query.cursor === undefined ? undefined : decodeCursor(query.cursor, cursorSchema).id;
    const rows = await this.db
      .select(PRODUCT_COLUMNS)
      .from(products)
      .where(and(productFilter(query), after === undefined ? undefined : lt(products.id, after)))
      .orderBy(desc(products.id))
      .limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      items: await this.toSummaries(page),
      nextCursor:
        rows.length > query.limit && last !== undefined ? encodeCursor({ id: last.id }) : null,
    };
  }

  /** One page of products with what their rows show: a query each for variants, stock, photos. */
  private async toSummaries(page: readonly ProductRow[]): Promise<AdminProductSummary[]> {
    const ids = page.map((product) => product.id);
    if (ids.length === 0) return [];
    const [variants, images] = await Promise.all([
      this.db
        .select(VARIANT_COLUMNS)
        .from(productVariants)
        .where(and(inArray(productVariants.productId, ids), isNull(productVariants.deletedAt))),
      firstImages(this.db, ids),
    ]);
    const [stock, linkOf] = await Promise.all([
      this.inventory.stockFor(variants.map((variant) => variant.id)),
      photoLinks(
        this.db,
        this.storage,
        [...images.values()].map((image) => image.s3Key),
      ),
    ]);
    const byProduct = Map.groupBy(variants, (variant) => variant.productId);
    return page.map((product) => {
      const image = images.get(product.id);
      return {
        ...toProductFields(product),
        ...variantTotals(byProduct.get(product.id) ?? [], stock),
        ...imageFields(image === undefined ? null : linkOf(image.s3Key)),
      };
    });
  }

  async get(id: string): Promise<AdminProduct> {
    const [product] = await this.db
      .select(PRODUCT_COLUMNS)
      .from(products)
      .where(and(eq(products.id, id), isNull(products.deletedAt)));
    if (product === undefined) throw notFound('product');
    return this.productResponse(product, await activeVariants(this.db, id), this.db);
  }

  async create(request: CreateProductRequest, context: AuditContext): Promise<AdminProduct> {
    const slug = request.slug ?? slugify(request.name.uk);
    if (slug === '') throw slugRequired();
    assertUniqueSkus(request.variants.map((variant) => variant.sku));
    assertOneMeasure(request.variants);
    assertDistinct(request.variants.map((variant) => variant.attributes));
    const details = storedDetails(request.details);
    // assertOneMeasure made them all the same; the schema requires at least one variant.
    const measure = request.variants[0]?.measure ?? 'piece';
    assertDetailsFitMeasure(measure, details);
    assertSamplesFitMeasure(measure, request.samplePrice);
    await this.textImages.assertStored(request.description);

    return this.db.transaction(async (tx) => {
      await lockActiveCategory(tx, request.categoryId, '/categoryId');
      const [product] = await orConflict(
        tx
          .insert(products)
          .values({
            categoryId: request.categoryId,
            slug,
            name: request.name,
            description: request.description,
            seoTitle: request.seoTitle,
            seoDescription: request.seoDescription,
            status: request.status,
            samplePriceAmount: request.samplePrice?.amount ?? null,
          })
          .returning(PRODUCT_COLUMNS),
      );
      if (product === undefined) throw new Error('Product insert returned no row');
      await rememberProductSlug(tx, product.id, null, product.slug);
      await writeDetails(tx, product.id, details);
      const variants = await orConflict(
        tx
          .insert(productVariants)
          .values(
            request.variants.map((variant, index) =>
              variantValues(product.id, variant, `/variants/${String(index)}`),
            ),
          )
          .returning(VARIANT_COLUMNS),
      );

      await this.audit.record(
        {
          action: 'product.created',
          entityType: 'product',
          entityId: product.id,
          changes: {
            name: { from: null, to: product.name },
            slug: { from: null, to: product.slug },
            categoryId: { from: null, to: product.categoryId },
            status: { from: null, to: product.status },
            ...(product.seoTitle !== null && { seoTitle: { from: null, to: product.seoTitle } }),
            ...(product.seoDescription !== null && {
              seoDescription: { from: null, to: product.seoDescription },
            }),
            ...(details !== null && { details: { from: null, to: details } }),
            ...(request.samplePrice !== null && {
              samplePrice: { from: null, to: request.samplePrice },
            }),
          },
        },
        context,
        tx,
      );
      for (const variant of variants) {
        await this.inventory.createStockLevel(variant.id, tx);
        await this.recordVariantCreated(variant, context, tx);
      }
      await writeCatalogChanged(this.outbox, kindOf(variants), product.id, tx);
      return this.productResponse(product, variants, tx);
    });
  }

  async update(
    id: string,
    request: UpdateProductRequest,
    context: AuditContext,
  ): Promise<AdminProduct> {
    await this.textImages.assertStored(request.description);
    return this.db.transaction(async (tx) => {
      const saved = await this.updateIn(tx, id, request, context);
      const { product, variants, changed, saleChanged } = saved;
      if (changed) await writeCatalogChanged(this.outbox, saleChanged ? 'sale' : 'product', id, tx);
      return this.productResponse(product, variants, tx);
    });
  }

  /** The update inside the caller's transaction; the caller tells the shop (`writeCatalogChanged`). */
  async updateIn(
    tx: Transaction,
    id: string,
    request: UpdateProductRequest,
    context: AuditContext,
  ): Promise<{
    product: ProductRow;
    variants: readonly VariantRow[];
    changed: boolean;
    /** Its sales went on show with it, or away. */
    saleChanged: boolean;
  }> {
    const current = await lockActiveProduct(tx, id);
    if (current.version !== request.version) throw staleVersion('product', current.version);
    const variants = await activeVariants(tx, id);
    const details = request.details === undefined ? undefined : storedDetails(request.details);
    const measure = variants[0]?.measure ?? 'piece';
    if (details !== undefined) assertDetailsFitMeasure(measure, details);
    if (request.samplePrice !== undefined) assertSamplesFitMeasure(measure, request.samplePrice);
    const changes = changedFields(
      {
        ...current,
        samplePrice: samplePriceOf(current.samplePriceAmount),
        details: withoutGroup(await adminDetailsOf(tx, id)),
      },
      { ...request, details },
    );
    if (Object.keys(changes).length === 0) {
      return { product: current, variants, changed: false, saleChanged: false };
    }
    if (request.categoryId !== undefined && 'categoryId' in changes) {
      await lockActiveCategory(tx, request.categoryId, '/categoryId');
    }

    const [updated] = await orConflict(
      tx
        .update(products)
        .set({
          ...(request.categoryId !== undefined && { categoryId: request.categoryId }),
          ...(request.name !== undefined && { name: request.name }),
          ...(request.description !== undefined && { description: request.description }),
          ...(request.seoTitle !== undefined && { seoTitle: request.seoTitle }),
          ...(request.seoDescription !== undefined && { seoDescription: request.seoDescription }),
          ...(request.slug !== undefined && { slug: request.slug }),
          ...(request.status !== undefined && { status: request.status }),
          ...(request.samplePrice !== undefined && {
            samplePriceAmount: request.samplePrice?.amount ?? null,
          }),
          version: current.version + 1,
        })
        .where(eq(products.id, id))
        .returning(PRODUCT_COLUMNS),
    );
    if (updated === undefined) throw new Error('Product update returned no row');
    await rememberProductSlug(tx, id, current.slug, updated.slug);
    if (details !== undefined && 'details' in changes) await writeDetails(tx, id, details);
    await this.audit.record(
      { action: 'product.updated', entityType: 'product', entityId: id, changes },
      context,
      tx,
    );
    const saleChanged = 'status' in changes && haveSale(variants);
    return { product: updated, variants, changed: true, saleChanged };
  }

  /** Soft-deletes the product and its variants together. */
  async remove(id: string, version: number, context: AuditContext): Promise<void> {
    await this.db.transaction(async (tx) => {
      const current = await lockActiveProduct(tx, id);
      if (current.version !== version) throw staleVersion('product', current.version);
      const deletedAt = new Date();
      const variants = await tx
        .update(productVariants)
        .set({ deletedAt, version: sql`${productVariants.version} + 1` })
        .where(and(eq(productVariants.productId, id), isNull(productVariants.deletedAt)))
        .returning(VARIANT_COLUMNS);
      await tx
        .update(products)
        .set({ deletedAt, version: current.version + 1 })
        .where(eq(products.id, id));
      await this.audit.record(
        { action: 'product.deleted', entityType: 'product', entityId: id },
        context,
        tx,
      );
      // Each variant is a change of its own (#111).
      for (const variant of variants) {
        await this.audit.record(
          { action: 'variant.deleted', entityType: 'product_variant', entityId: variant.id },
          context,
          tx,
        );
      }
      await writeCatalogChanged(this.outbox, kindOf(variants), id, tx);
    });
  }

  async addVariant(
    productId: string,
    input: VariantInput,
    context: AuditContext,
  ): Promise<AdminVariant> {
    return this.db.transaction(async (tx) => {
      await lockActiveProduct(tx, productId);
      const existing = await activeVariants(tx, productId);
      const measure = existing[0]?.measure;
      if (measure !== undefined && input.measure !== measure) {
        throw conflict(
          'measure_mismatch',
          `This product's variants are sold by the ${measure === 'length' ? 'length' : 'piece'}; a new variant must be too.`,
        );
      }
      assertDistinct([...existing.map((variant) => variant.attributes), input.attributes]);
      const [variant] = await orConflict(
        tx
          .insert(productVariants)
          .values(variantValues(productId, input))
          .returning(VARIANT_COLUMNS),
      );
      if (variant === undefined) throw new Error('Variant insert returned no row');
      await this.inventory.createStockLevel(variant.id, tx);
      await this.recordVariantCreated(variant, context, tx);
      await writeCatalogChanged(this.outbox, kindOf([variant]), productId, tx);
      return this.variantResponse(variant, tx);
    });
  }

  async updateVariant(
    id: string,
    request: UpdateVariantRequest,
    context: AuditContext,
  ): Promise<AdminVariant> {
    return this.db.transaction(async (tx) => {
      const { variant, changed, saleChanged } = await this.updateVariantIn(
        tx,
        id,
        request,
        context,
      );
      if (changed) {
        const kind = saleChanged ? 'sale' : 'product';
        await writeCatalogChanged(this.outbox, kind, variant.productId, tx);
      }
      return this.variantResponse(variant, tx);
    });
  }

  /** As `updateIn`, for a variant. */
  async updateVariantIn(
    tx: Transaction,
    id: string,
    request: UpdateVariantRequest,
    context: AuditContext,
  ): Promise<{ variant: VariantRow; changed: boolean; saleChanged: boolean }> {
    const current = await lockActiveVariant(tx, id);
    if (current.version !== request.version) throw staleVersion('variant', current.version);
    assertFieldsFitMeasure(current.measure, request);
    assertMinFitsStep(current, request);
    // Fabric's price per metre is stored per 10 cm; changes are recorded as stored.
    const price =
      request.pricePerMetre === undefined
        ? request.price
        : {
            amount: pricePerStep(request.pricePerMetre.amount),
            currency: request.pricePerMetre.currency,
          };
    const saleBefore = storedSaleOf(current);
    const sale = saleBeside(
      price?.amount ?? current.priceAmount,
      request.sale === undefined ? saleBefore : storedSale(current.measure, request.sale),
      saleBefore,
    );
    const changes = changedFields(
      {
        sku: current.sku,
        sale: saleBefore,
        price: { amount: current.priceAmount, currency: current.currency },
        minQuantity: current.minQuantity,
        quantityStep: current.quantityStep,
        attributes: current.attributes,
        colorFamilies: current.colorFamilies,
        swatchHex: current.swatchHex,
      },
      {
        sku: request.sku,
        sale,
        price,
        minQuantity: request.minQuantity,
        quantityStep: request.quantityStep,
        attributes: request.attributes,
        colorFamilies: request.colorFamilies,
        swatchHex: request.swatchHex,
      },
    );
    if (Object.keys(changes).length === 0) {
      return { variant: current, changed: false, saleChanged: false };
    }
    if (request.attributes !== undefined && 'attributes' in changes) {
      const others = (await activeVariants(tx, current.productId)).filter(
        (variant) => variant.id !== id,
      );
      assertDistinct([...others.map((variant) => variant.attributes), request.attributes]);
    }

    const [updated] = await orConflict(
      tx
        .update(productVariants)
        .set({
          ...(request.sku !== undefined && { sku: request.sku }),
          ...(price !== undefined && { priceAmount: price.amount, currency: price.currency }),
          ...saleColumns(sale),
          ...(request.minQuantity !== undefined && { minQuantity: request.minQuantity }),
          ...(request.quantityStep !== undefined && { quantityStep: request.quantityStep }),
          ...(request.attributes !== undefined && { attributes: request.attributes }),
          ...(request.colorFamilies !== undefined && { colorFamilies: request.colorFamilies }),
          ...(request.swatchHex !== undefined && { swatchHex: request.swatchHex }),
          version: current.version + 1,
        })
        .where(eq(productVariants.id, id))
        .returning(VARIANT_COLUMNS),
    );
    if (updated === undefined) throw new Error('Variant update returned no row');
    await this.audit.record(
      { action: 'variant.updated', entityType: 'product_variant', entityId: id, changes },
      context,
      tx,
    );
    return { variant: updated, changed: true, saleChanged: 'sale' in changes };
  }

  /** A product keeps at least one variant: delete the product instead of its last one. */
  async removeVariant(id: string, version: number, context: AuditContext): Promise<void> {
    await this.db.transaction(async (tx) => {
      const current = await lockActiveVariant(tx, id);
      if (current.version !== version) throw staleVersion('variant', current.version);
      const [others] = await tx
        .select({ id: productVariants.id })
        .from(productVariants)
        .where(
          and(
            eq(productVariants.productId, current.productId),
            ne(productVariants.id, id),
            isNull(productVariants.deletedAt),
          ),
        )
        .limit(1);
      if (others === undefined) {
        throw conflict(
          'last_variant',
          'A product needs at least one variant. Delete the product instead.',
        );
      }
      await tx
        .update(productVariants)
        .set({ deletedAt: new Date(), version: current.version + 1 })
        .where(eq(productVariants.id, id));
      // Its images stay, now showing the whole product (#84), each change audited (#111).
      const unlinked = await tx
        .update(productImages)
        .set({ variantId: null, version: sql`${productImages.version} + 1` })
        .where(eq(productImages.variantId, id))
        .returning({ id: productImages.id });
      await this.audit.record(
        { action: 'variant.deleted', entityType: 'product_variant', entityId: id },
        context,
        tx,
      );
      for (const image of unlinked) {
        await this.audit.record(
          {
            action: 'product_image.updated',
            entityType: 'product_image',
            entityId: image.id,
            changes: { variantId: { from: id, to: null } },
          },
          context,
          tx,
        );
      }
      await writeCatalogChanged(this.outbox, kindOf([current]), current.productId, tx);
    });
  }

  async getStock(variantId: string): Promise<VariantStock> {
    // A read needs no lock: it would end before the stock is read anyway (#143).
    await findActiveVariant(this.db, variantId);
    const stock = await this.inventory.stockFor([variantId]);
    return { variantId, ...stockOf(stock, variantId) };
  }

  /** Holds the variant `FOR SHARE`, so it cannot be deleted while its stock changes. */
  async setStock(
    variantId: string,
    request: SetStockRequest,
    context: AuditContext,
  ): Promise<VariantStock> {
    return this.db.transaction(async (tx) => {
      const { productId } = await shareActiveVariant(tx, variantId);
      const stock = await this.inventory.setAvailable(variantId, request, context, tx);
      await writeCatalogChanged(this.outbox, 'product', productId, tx);
      return stock;
    });
  }

  private async recordVariantCreated(
    variant: VariantRow,
    context: AuditContext,
    tx: Transaction,
  ): Promise<void> {
    await this.audit.record(
      {
        action: 'variant.created',
        entityType: 'product_variant',
        entityId: variant.id,
        changes: {
          productId: { from: null, to: variant.productId },
          sku: { from: null, to: variant.sku },
          price: { from: null, to: { amount: variant.priceAmount, currency: variant.currency } },
          ...(variant.salePriceAmount !== null && {
            sale: { from: null, to: storedSaleOf(variant) },
          }),
          measure: { from: null, to: variant.measure },
          minQuantity: { from: null, to: variant.minQuantity },
          quantityStep: { from: null, to: variant.quantityStep },
          attributes: { from: null, to: variant.attributes },
          ...(variant.colorFamilies.length > 0 && {
            colorFamilies: { from: null, to: variant.colorFamilies },
          }),
          ...(variant.swatchHex !== null && { swatchHex: { from: null, to: variant.swatchHex } }),
        },
      },
      context,
      tx,
    );
  }
}

async function activeVariants(db: Database | Transaction, productId: string) {
  return db
    .select(VARIANT_COLUMNS)
    .from(productVariants)
    .where(and(eq(productVariants.productId, productId), isNull(productVariants.deletedAt)))
    .orderBy(asc(productVariants.createdAt), asc(productVariants.id));
}

async function lockActiveProduct(tx: Transaction, id: string): Promise<ProductRow> {
  const [row] = await tx
    .select(PRODUCT_COLUMNS)
    .from(products)
    .where(and(eq(products.id, id), isNull(products.deletedAt)))
    .for('update');
  if (row === undefined) throw notFound('product');
  return row;
}

/** Locks the variant's product, then the variant (always in that order: no deadlocks). */
async function lockActiveVariant(tx: Transaction, id: string): Promise<VariantRow> {
  const [found] = await tx
    .select({ productId: productVariants.productId })
    .from(productVariants)
    .where(eq(productVariants.id, id));
  if (found === undefined) throw notFound('variant');
  const [product] = await tx
    .select({ id: products.id })
    .from(products)
    .where(and(eq(products.id, found.productId), isNull(products.deletedAt)))
    .for('update');
  if (product === undefined) throw notFound('variant');
  const [variant] = await tx
    .select(VARIANT_COLUMNS)
    .from(productVariants)
    .where(and(eq(productVariants.id, id), isNull(productVariants.deletedAt)))
    .for('update');
  if (variant === undefined) throw notFound('variant');
  return variant;
}

/** A variant that is not deleted, of a product that is not deleted. */
function activeVariantQuery(executor: DbExecutor, id: string) {
  return executor
    .select({ id: productVariants.id, productId: productVariants.productId })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(
      and(
        eq(productVariants.id, id),
        isNull(productVariants.deletedAt),
        isNull(products.deletedAt),
      ),
    );
}

/** 404 unless the variant exists, without locking it. */
async function findActiveVariant(executor: DbExecutor, id: string): Promise<void> {
  const [variant] = await activeVariantQuery(executor, id);
  if (variant === undefined) throw notFound('variant');
}

/** An existing variant of an existing product, held `FOR SHARE` until the transaction ends. */
async function shareActiveVariant(tx: Transaction, id: string): Promise<{ productId: string }> {
  const [variant] = await activeVariantQuery(tx, id).for('share', { of: productVariants });
  if (variant === undefined) throw notFound('variant');
  return variant;
}

/** Holds the category `FOR SHARE`: a concurrent delete of it waits for this transaction. */
async function lockActiveCategory(tx: Transaction, id: string, pointer: string): Promise<void> {
  const [category] = await tx
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.id, id), isNull(categories.deletedAt)))
    .for('share');
  if (category === undefined) throw unknownCategory(pointer);
}
