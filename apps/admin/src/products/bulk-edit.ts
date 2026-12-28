import { bulkProductChangeSchema } from '@shop/contracts';
import type {
  BulkPriceChange,
  BulkProductChange,
  BulkProductPreviewItem,
  BulkProductPreviewRequest,
  BulkProductRequest,
  BulkProductResult,
  Money,
} from '@shop/contracts';

import { kopiykasOf } from '../staff/kopiykas';

export const BULK_FIELDS = ['status', 'category', 'price', 'samplePrice'] as const;
export type BulkField = (typeof BULK_FIELDS)[number];

/** How a price changes, as staff choose it: nobody types a minus. */
export const PRICE_WAYS = ['percentUp', 'percentDown', 'amountUp', 'amountDown', 'fixed'] as const;
export type PriceWay = (typeof PRICE_WAYS)[number];

export type BulkSelection = BulkProductPreviewRequest['products'];
export type BulkEdits = BulkProductRequest['products'];

export type ChangeMistake = 'category' | 'number' | 'tenKopiykas';

/** One field as typed; empty when the form does not have it now. */
export function textIn(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

/** The change the form asks for, or which of its fields makes no sense. */
export function changeIn(form: FormData): BulkProductChange | ChangeMistake {
  const text = (name: string) => textIn(form, name);
  const field = text('field');
  if (field === 'status') return parsed({ field, status: text('status') }) ?? 'number';
  if (field === 'category') return parsed({ field, categoryId: text('categoryId') }) ?? 'category';
  const way = text('way');
  if (way === 'remove') return parsed({ field, change: null }) ?? 'number';
  const typed = kopiykasOf(text('number'));
  if (typed === null) return 'number';
  if (way === 'fixed' && typed % 10 !== 0) return 'tenKopiykas';
  return parsed({ field, change: priceChange(way, typed) }) ?? 'number';
}

function parsed(change: unknown): BulkProductChange | undefined {
  return bulkProductChangeSchema.safeParse(change).data;
}

/** `typed` has two decimals, so of a percent it is the hundredths the API takes. */
function priceChange(way: string, typed: number): BulkPriceChange {
  switch (way) {
    case 'percentUp':
      return { how: 'percent', basisPoints: typed };
    case 'percentDown':
      return { how: 'percent', basisPoints: -typed };
    case 'amountUp':
      return { how: 'amount', amount: typed };
    case 'amountDown':
      return { how: 'amount', amount: -typed };
    default:
      return { how: 'fixed', amount: typed };
  }
}

type VariantPrice = BulkEdits[number]['variants'][number]['price'];

/** Catalog prices are in hryvnias only; the API checks it again. */
const priceOf = ({ amount }: Money): VariantPrice => ({ amount, currency: 'UAH' });

const ownValues = ({ status, categoryId, samplePrice }: BulkProductPreviewItem['after']) => ({
  ...(status !== undefined && { status }),
  ...(categoryId !== undefined && { categoryId }),
  ...(samplePrice !== undefined && {
    samplePrice: samplePrice === null ? null : priceOf(samplePrice),
  }),
});

/** Exactly what the preview showed. */
export function editsOf(items: readonly BulkProductPreviewItem[]): BulkEdits {
  return items.map(({ productId, version, after, variants }) => ({
    productId,
    version,
    ...ownValues(after),
    variants: variants.map((variant) => ({
      id: variant.id,
      version: variant.version,
      price: priceOf(variant.after),
    })),
  }));
}

/** The old values of what was changed, with the versions it has now. */
export function undoOf(
  items: readonly BulkProductPreviewItem[],
  results: readonly BulkProductResult[],
): BulkEdits {
  const byId = new Map(items.map((item) => [item.productId, item]));
  return results.flatMap(({ productId, outcome, version, variants }) => {
    const item = byId.get(productId);
    if (item === undefined || outcome !== 'changed' || version === null) return [];
    const before = new Map(item.variants.map((variant) => [variant.id, variant.before]));
    return [
      {
        productId,
        version,
        ...ownValues(item.before),
        variants: variants.flatMap(({ id, version: now }) => {
          const price = before.get(id);
          return price === undefined ? [] : [{ id, version: now, price: priceOf(price) }];
        }),
      },
    ];
  });
}

export interface PriceLine {
  readonly before: Money;
  readonly after: Money;
  readonly skus: readonly string[];
}

/** A product's new prices, one line for the colours that cost the same. */
export function priceLines({ variants }: Pick<BulkProductPreviewItem, 'variants'>): PriceLine[] {
  const groups = Map.groupBy(variants, ({ before, after }) => [before.amount, after.amount].join());
  return [...groups.values()].flatMap((group) => {
    const [first] = group;
    if (first === undefined) return [];
    return [{ before: first.before, after: first.after, skus: group.map(({ sku }) => sku) }];
  });
}
