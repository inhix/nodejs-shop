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

import { isDay, kyivDayOf } from '../orders/kyiv-day';
import { kopiykasOf } from '../staff/kopiykas';

export const BULK_FIELDS = ['status', 'category', 'price', 'sale', 'samplePrice'] as const;
export type BulkField = (typeof BULK_FIELDS)[number];

/** How a price changes, as staff choose it: nobody types a minus. */
export const PRICE_WAYS = ['percentUp', 'percentDown', 'amountUp', 'amountDown', 'fixed'] as const;
/** The same for a sale, which only lowers. */
export const SALE_WAYS = ['percentDown', 'amountDown', 'fixed'] as const;
export type PriceWay = (typeof PRICE_WAYS)[number];

export type BulkSelection = BulkProductPreviewRequest['products'];
export type BulkEdits = BulkProductRequest['products'];

export type ChangeMistake = 'category' | 'number' | 'tenKopiykas' | SaleDayMistake;

/** What is wrong with a sale's days, each about one of the two fields. */
export type SaleDayMistake = 'startsOn' | 'endsOn' | 'endsBefore' | 'dayOver';

/** One field as typed; empty when the form does not have it now. */
export function textIn(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

/** The change the form asks for, or which of its fields makes no sense. */
export function changeIn(
  form: FormData,
  /** The day it is in Kyiv. */
  today: string = kyivDayOf(new Date().toISOString()),
): BulkProductChange | ChangeMistake {
  const text = (name: string) => textIn(form, name);
  const field = text('field');
  if (field === 'status') return parsed({ field, status: text('status') }) ?? 'number';
  if (field === 'category') return parsed({ field, categoryId: text('categoryId') }) ?? 'category';
  const way = text('way');
  if (way === 'remove') {
    return parsed(field === 'sale' ? { field, sale: null } : { field, change: null }) ?? 'number';
  }
  const typed = kopiykasOf(text('number'));
  if (typed === null) return 'number';
  if (way === 'fixed' && typed % 10 !== 0) return 'tenKopiykas';
  if (field === 'sale') return saleIn(text, priceChange(way, typed), today);
  return parsed({ field, change: priceChange(way, typed) }) ?? 'number';
}

function saleIn(
  text: (name: string) => string,
  discount: BulkPriceChange,
  today: string,
): BulkProductChange | ChangeMistake {
  const [startsOn, endsOn] = [text('startsOn'), text('endsOn')];
  if (!isDay(startsOn)) return 'startsOn';
  if (!isDay(endsOn)) return 'endsOn';
  if (endsOn < startsOn) return 'endsBefore';
  if (endsOn < today) return 'dayOver';
  return parsed({ field: 'sale', sale: { discount, startsOn, endsOn } }) ?? 'number';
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

type VariantPrice = NonNullable<BulkEdits[number]['variants'][number]['price']>;
type PreviewVariant = BulkProductPreviewItem['variants'][number];
export type PreviewSale = NonNullable<PreviewVariant['sale']>['after'];

/** Catalog prices are in hryvnias only; the API checks it again. */
const priceOf = ({ amount }: Money): VariantPrice => ({ amount, currency: 'UAH' });

/** The new price or sale of a variant, or with `before` the old one. */
function valueOf(variant: PreviewVariant, when: 'before' | 'after') {
  if (variant.sale === undefined) return { price: priceOf(variant[when]) };
  const sale = variant.sale[when];
  return { sale: sale === null ? null : { ...sale, price: priceOf(sale.price) } };
}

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
      ...valueOf(variant, 'after'),
    })),
  }));
}

/** The API and the admin's own server take 1 MB; well under it, also for the text around. */
const MAX_REQUEST_LENGTH = 500_000;

/** The same edits in requests that are not too large: 200 products can have thousands of variants. */
export function requestsOf(edits: BulkEdits, maxLength = MAX_REQUEST_LENGTH): BulkEdits[] {
  const requests: BulkEdits[] = [];
  let length = Infinity;
  for (const edit of edits) {
    const own = JSON.stringify(edit).length;
    length += own;
    if (length > maxLength) {
      requests.push([]);
      length = own;
    }
    requests.at(-1)?.push(edit);
  }
  return requests;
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
    const before = new Map(
      item.variants.map((variant) => [variant.id, valueOf(variant, 'before')]),
    );
    return [
      {
        productId,
        version,
        ...ownValues(item.before),
        variants: variants.flatMap(({ id, version: now }) => {
          const value = before.get(id);
          return value === undefined ? [] : [{ id, version: now, ...value }];
        }),
      },
    ];
  });
}

export interface PriceLine {
  readonly before: Money;
  readonly after: Money;
  readonly sale: PreviewVariant['sale'];
  readonly skus: readonly string[];
}

/** A product's new prices, one line for the colours that cost the same. */
export function priceLines({ variants }: Pick<BulkProductPreviewItem, 'variants'>): PriceLine[] {
  const groups = Map.groupBy(variants, ({ before, after, sale }) =>
    JSON.stringify([before.amount, after.amount, sale]),
  );
  return [...groups.values()].flatMap((group) => {
    const [first] = group;
    if (first === undefined) return [];
    return [
      {
        before: first.before,
        after: first.after,
        sale: first.sale,
        skus: group.map(({ sku }) => sku),
      },
    ];
  });
}
