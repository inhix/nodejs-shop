import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type {
  BulkPreviewProblem,
  BulkPriceChange,
  BulkProductChange,
  BulkProductEdit,
  BulkProductOutcome,
  BulkProductPreview,
  BulkProductPreviewItem,
  BulkProductPreviewRequest,
  BulkProductRequest,
  BulkProductResponse,
  BulkProductResult,
  Money,
  UpdateVariantRequest,
} from '@shop/contracts';
import { MAX_BULK_PRODUCTS, pricePerMetre, STEPS_PER_METRE } from '@shop/contracts';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database, Transaction } from '../database/drizzle.js';
import { isDatabaseBusy } from '../database/errors.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { ValidationProblemException } from '../http/validation.js';
import { InventoryService, NO_STOCK } from '../inventory/inventory.service.js';
import type { AuditContext } from '../platform/audit/audit.service.js';
import { OutboxService } from '../platform/outbox/outbox.service.js';
import { AdminProductsService, productFilter } from './admin-products.service.js';
import { changedPrice } from './bulk-prices.js';
import { writeCatalogChanged } from './catalog.events.js';
import { categories, products, productVariants } from './catalog.schema.js';
import { conflict, sameValue, unknownCategory } from './editing.js';
import { firstImages } from './images.js';
import { blocksPrice, openSaleOf, shopDay } from './sale-price.js';
import { samplePriceOf } from './sample-price.js';

const PRODUCT = {
  id: products.id,
  version: products.version,
  name: products.name,
  status: products.status,
  categoryId: products.categoryId,
  samplePriceAmount: products.samplePriceAmount,
};

const VARIANT = {
  id: productVariants.id,
  productId: productVariants.productId,
  version: productVariants.version,
  sku: productVariants.sku,
  attributes: productVariants.attributes,
  measure: productVariants.measure,
  minQuantity: productVariants.minQuantity,
  priceAmount: productVariants.priceAmount,
  salePriceAmount: productVariants.salePriceAmount,
  saleStartsOn: productVariants.saleStartsOn,
  saleEndsOn: productVariants.saleEndsOn,
  currency: productVariants.currency,
};

type ProductRow = Pick<
  typeof products.$inferSelect,
  'id' | 'version' | 'name' | 'status' | 'categoryId' | 'samplePriceAmount'
>;
type VariantRow = Pick<typeof productVariants.$inferSelect, keyof typeof VARIANT>;

type Planned = Pick<BulkProductPreviewItem, 'before' | 'after' | 'variants'>;

/**
 * Changes many products at once (#725, ADR 0051): a preview works out the new values, and saving
 * takes exactly those. Every product is saved in a transaction of its own by the same code as a
 * single edit, so one that is refused does not stop the others.
 */
@Injectable()
export class BulkProductsService {
  private readonly logger = new Logger(BulkProductsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(AdminProductsService) private readonly products: AdminProductsService,
    @Inject(InventoryService) private readonly inventory: InventoryService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
  ) {}

  /** What the change would do to each product, newest first. Those deleted are left out. */
  async preview({
    products: chosen,
    change,
  }: BulkProductPreviewRequest): Promise<BulkProductPreview> {
    if (change.field === 'category') await this.assertCategory(change.categoryId);
    if (change.field === 'sale' && change.sale !== null && change.sale.endsOn < shopDay()) {
      throw conflict('sale_over', "The sale's last day is in the past.");
    }
    const rows = await this.db
      .select(PRODUCT)
      .from(products)
      .where(
        'ids' in chosen
          ? and(isNull(products.deletedAt), inArray(products.id, chosen.ids))
          : productFilter(chosen.filter),
      )
      .orderBy(desc(products.id))
      .limit(MAX_BULK_PRODUCTS + 1);
    if (rows.length > MAX_BULK_PRODUCTS) {
      throw conflict(
        'too_many_products',
        `A bulk edit takes at most ${String(MAX_BULK_PRODUCTS)} products.`,
        { limit: MAX_BULK_PRODUCTS },
      );
    }
    if (rows.length === 0) return { items: [] };
    const variants = Map.groupBy(
      await this.db
        .select(VARIANT)
        .from(productVariants)
        .where(
          and(
            inArray(
              productVariants.productId,
              rows.map(({ id }) => id),
            ),
            isNull(productVariants.deletedAt),
          ),
        )
        .orderBy(asc(productVariants.createdAt), asc(productVariants.id)),
      ({ productId }) => productId,
    );
    const items = rows.map((row) => previewOf(row, variants.get(row.id) ?? [], change));
    return { items: await this.withWarnings(items, variants) };
  }

  /** Saves the products one after another; each has its own answer, in the request's order. */
  async save(request: BulkProductRequest, context: AuditContext): Promise<BulkProductResponse> {
    const results: BulkProductResult[] = [];
    for (const edit of request.products) results.push(await this.saveOne(edit, context));
    return { results };
  }

  private async saveOne(edit: BulkProductEdit, context: AuditContext): Promise<BulkProductResult> {
    const save = () => this.db.transaction((tx) => this.write(tx, edit, context));
    try {
      return await save().catch((error: unknown) => {
        // An order or a colleague held the product: once more, as staff would do themselves.
        if (isDatabaseBusy(error)) return save();
        throw error;
      });
    } catch (error) {
      const outcome = refusal(error);
      if (isDatabaseBusy(error)) {
        this.logger.warn({ err: error, productId: edit.productId }, 'Bulk edit: database busy');
      } else if (outcome === 'failed') {
        this.logger.error({ err: error, productId: edit.productId }, 'Bulk edit failed');
      }
      return { productId: edit.productId, outcome, version: null, variants: [] };
    }
  }

  private async write(
    tx: Transaction,
    { productId, version, variants, ...fields }: BulkProductEdit,
    context: AuditContext,
  ): Promise<BulkProductResult> {
    let changed = false;
    let saleChanged = false;
    let current = version;
    const savedVariants: BulkProductResult['variants'] = [];
    // First the product, which also locks it before its variants.
    if (Object.keys(fields).length > 0) {
      const saved = await this.products.updateIn(tx, productId, { version, ...fields }, context);
      current = saved.product.version;
      if (saved.changed) changed = true;
      if (saved.saleChanged) saleChanged = true;
    }
    for (const { id, version: seen, price, sale } of variants) {
      const [found] = await tx
        .select({ measure: productVariants.measure })
        .from(productVariants)
        .where(and(eq(productVariants.id, id), eq(productVariants.productId, productId)));
      if (found === undefined) throw new ProblemException(HttpStatus.NOT_FOUND);
      const priced =
        price === undefined ? {} : found.measure === 'length' ? perMetre(price) : { price };
      const saved = await this.products.updateVariantIn(
        tx,
        id,
        { version: seen, ...priced, ...(sale !== undefined && { sale }) },
        context,
      );
      savedVariants.push({ id, version: saved.variant.version });
      if (saved.changed) changed = true;
      if (saved.saleChanged) saleChanged = true;
    }
    if (changed) {
      await writeCatalogChanged(this.outbox, saleChanged ? 'sale' : 'product', productId, tx);
    }
    return {
      productId,
      outcome: changed ? 'changed' : 'unchanged',
      version: current,
      variants: savedVariants,
    };
  }

  private async assertCategory(id: string): Promise<void> {
    const [category] = await this.db
      .select({ id: categories.id })
      .from(categories)
      .where(and(eq(categories.id, id), isNull(categories.deletedAt)));
    if (category === undefined) throw unknownCategory('/change/categoryId');
  }

  /** What is missing on the products that would go on sale. */
  private async withWarnings(
    items: readonly BulkProductPreviewItem[],
    variants: ReadonlyMap<string, readonly VariantRow[]>,
  ): Promise<BulkProductPreviewItem[]> {
    const going = items.filter(({ after }) => after.status === 'active').map((i) => i.productId);
    if (going.length === 0) return [...items];
    const [photos, stock] = await Promise.all([
      firstImages(this.db, going),
      this.inventory.stockFor(going.flatMap((id) => (variants.get(id) ?? []).map((v) => v.id))),
    ]);
    return items.map((item) => {
      if (item.after.status !== 'active') return item;
      const sellable = (variants.get(item.productId) ?? []).some(
        ({ id, minQuantity }) => (stock.get(id) ?? NO_STOCK).available >= minQuantity,
      );
      return {
        ...item,
        warnings: [
          ...(photos.has(item.productId) ? [] : (['no_photo'] as const)),
          ...(sellable ? [] : (['no_stock'] as const)),
        ],
      };
    });
  }
}

function previewOf(
  row: ProductRow,
  variants: readonly VariantRow[],
  change: BulkProductChange,
): BulkProductPreviewItem {
  const planned = plan(row, variants, change);
  const refused = typeof planned === 'string';
  return {
    productId: row.id,
    version: row.version,
    name: row.name,
    measure: variants[0]?.measure ?? 'piece',
    before: ownValue(row, change),
    ...(refused
      ? { after: {}, variants: [] }
      : { after: planned.after, variants: planned.variants }),
    problem: refused ? planned : null,
    warnings: [],
  };
}

/** The product's own field that the change is about, as it is now. */
function ownValue(row: ProductRow, { field }: BulkProductChange): Planned['before'] {
  if (field === 'status') return { status: row.status };
  if (field === 'category') return { categoryId: row.categoryId };
  return field === 'price' || field === 'sale'
    ? {}
    : { samplePrice: samplePriceOf(row.samplePriceAmount) };
}

function plan(
  row: ProductRow,
  variants: readonly VariantRow[],
  change: BulkProductChange,
): Omit<Planned, 'before'> | BulkPreviewProblem {
  switch (change.field) {
    case 'status':
      return row.status === change.status
        ? 'unchanged'
        : { after: { status: change.status }, variants: [] };
    case 'category':
      return row.categoryId === change.categoryId
        ? 'unchanged'
        : { after: { categoryId: change.categoryId }, variants: [] };
    case 'samplePrice':
      return planSample(row, variants, change.change);
    case 'price':
      return planPrices(variants, change.change);
    case 'sale':
      return planSales(variants, change.sale);
  }
}

function planSample(
  { samplePriceAmount: current }: ProductRow,
  variants: readonly VariantRow[],
  change: BulkPriceChange | null,
): Omit<Planned, 'before'> | BulkPreviewProblem {
  if (variants[0]?.measure !== 'length') return 'not_sold_by_length';
  if (change === null) {
    return current === null ? 'unchanged' : { after: { samplePrice: null }, variants: [] };
  }
  if (current === null && change.how !== 'fixed') return 'no_sample_price';
  const next = changedPrice(current ?? 0, change);
  if (typeof next === 'string') return next;
  return next === current
    ? 'unchanged'
    : { after: { samplePrice: samplePriceOf(next) }, variants: [] };
}

/** All of a product's prices, or none: half a change is not what staff asked for. */
function planPrices(
  variants: readonly VariantRow[],
  change: BulkPriceChange,
): Omit<Planned, 'before'> | BulkPreviewProblem {
  const changed: Planned['variants'] = [];
  for (const variant of variants) {
    const { id, version, sku, attributes, measure, priceAmount, currency } = variant;
    const current = measure === 'length' ? pricePerMetre(priceAmount) : priceAmount;
    const next = changedPrice(current, change);
    if (typeof next === 'string') return next;
    if (next === current) continue;
    if (blocksPrice(variant, measure === 'length' ? next / STEPS_PER_METRE : next)) {
      return 'below_sale_price';
    }
    const money = (amount: number): Money => ({ amount, currency });
    changed.push({ id, version, sku, attributes, before: money(current), after: money(next) });
  }
  return changed.length === 0 ? 'unchanged' : { after: {}, variants: changed };
}

/** All of a product's sales, or none, like its prices. */
function planSales(
  variants: readonly VariantRow[],
  sale: Extract<BulkProductChange, { field: 'sale' }>['sale'],
): Omit<Planned, 'before'> | BulkPreviewProblem {
  const changed: Planned['variants'] = [];
  for (const variant of variants) {
    const { id, version, sku, attributes, measure, priceAmount, currency } = variant;
    const shown = (amount: number): Money => ({
      amount: measure === 'length' ? pricePerMetre(amount) : amount,
      currency,
    });
    const normal = shown(priceAmount);
    const open = openSaleOf(variant);
    const before =
      open === null
        ? null
        : { price: shown(open.amount), startsOn: open.startsOn, endsOn: open.endsOn };
    let after: typeof before = null;
    if (sale !== null) {
      const { discount, startsOn, endsOn } = sale;
      const next = changedPrice(normal.amount, discount);
      if (typeof next === 'string') return next;
      if (next >= normal.amount) return 'sale_not_lower';
      after = { price: { amount: next, currency }, startsOn, endsOn };
    }
    if (sameValue(before, after)) continue;
    const unchanged = { before: normal, after: normal };
    changed.push({ id, version, sku, attributes, ...unchanged, sale: { before, after } });
  }
  return changed.length === 0 ? 'unchanged' : { after: {}, variants: changed };
}

type PriceInput = NonNullable<BulkProductEdit['variants'][number]['price']>;

/** 400 for what a fabric cannot cost per 10 cm (ADR 0032). */
function perMetre(price: PriceInput): Pick<UpdateVariantRequest, 'pricePerMetre'> {
  if (price.amount % STEPS_PER_METRE !== 0) throw new ValidationProblemException([]);
  return { pricePerMetre: price };
}

/** Why one product was not saved. Anything not foreseen is our own error. */
function refusal(error: unknown): BulkProductOutcome {
  if (!(error instanceof ProblemException)) return 'failed';
  if (error.code === 'stale_version') return 'stale_version';
  // A price or a sale was entered after the preview, or the last day went by.
  if (error.code === 'sale_not_lower' || error.code === 'sale_over') return 'invalid';
  if (error.getStatus() === (HttpStatus.NOT_FOUND as number)) return 'not_found';
  if (error instanceof ValidationProblemException) {
    const { errors } = error.extensions;
    const unknown =
      Array.isArray(errors) &&
      errors.some(({ code }: { code?: unknown }) => code === 'unknown_category');
    return unknown ? 'unknown_category' : 'invalid';
  }
  return 'failed';
}
