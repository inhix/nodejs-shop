import type { Measure, ProductSale, VariantSale, VariantSaleInput } from '@shop/contracts';
import { pricePerMetre, pricePerStep, STEPS_PER_METRE } from '@shop/contracts';
import { sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';

import { ValidationProblemException } from '../http/validation.js';
import { productVariants } from './catalog.schema.js';
import { conflict } from './editing.js';

/** Sales start and end at midnight in Kyiv, wherever the server is. */
const SHOP_TIME_ZONE = 'Europe/Kyiv';

/**
 * The day it is in the shop, in SQL. A subquery, so that Postgres works it out once and not for
 * every variant it reads: that took up to two thirds of a catalog query's time.
 */
export const SHOP_DAY = sql`(SELECT (now() AT TIME ZONE '${sql.raw(SHOP_TIME_ZONE)}')::date)`;

/** The same as `YYYY-MM-DD`: `en-CA` writes dates that way. */
const DAY_FORMAT = new Intl.DateTimeFormat('en-CA', {
  timeZone: SHOP_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function shopDay(now: Date = new Date()): string {
  return DAY_FORMAT.format(now);
}

const currentPrice = (price: SQL, sale: SQL, startsOn: SQL, endsOn: SQL): SQL<number> =>
  sql<number>`CASE WHEN ${SHOP_DAY} BETWEEN ${startsOn} AND ${endsOn} THEN ${sale} ELSE ${price} END`;

/**
 * What one quantity costs today (ADR 0056): the sale's price on its days, otherwise the normal
 * one. Everything customers see or pay reads this, never `price_amount` itself.
 */
export const CURRENT_PRICE = currentPrice(
  sql`${productVariants.priceAmount}`,
  sql`${productVariants.salePriceAmount}`,
  sql`${productVariants.saleStartsOn}`,
  sql`${productVariants.saleEndsOn}`,
);

/** Whether the variant `v` is on sale today; never true without a sale. */
export const V_ON_SALE = sql`coalesce(${SHOP_DAY} BETWEEN v.sale_starts_on AND v.sale_ends_on, false)`;

/** `CURRENT_PRICE` in hand-written SQL, where the variants are `v`. */
export const CURRENT_PRICE_OF_V = currentPrice(
  sql`v.price_amount`,
  sql`v.sale_price_amount`,
  sql`v.sale_starts_on`,
  sql`v.sale_ends_on`,
);

/** A sale as stored: the price is for one quantity, so for 10 cm of fabric (ADR 0032). */
export interface StoredSale {
  readonly amount: number;
  readonly startsOn: string;
  readonly endsOn: string;
}

interface SaleColumns {
  readonly salePriceAmount: number | null;
  readonly saleStartsOn: string | null;
  readonly saleEndsOn: string | null;
}

export function storedSaleOf(row: SaleColumns): StoredSale | null {
  const { salePriceAmount: amount, saleStartsOn: startsOn, saleEndsOn: endsOn } = row;
  return amount === null || startsOn === null || endsOn === null
    ? null
    : { amount, startsOn, endsOn };
}

export function saleColumns(sale: StoredSale | null): SaleColumns {
  return {
    salePriceAmount: sale?.amount ?? null,
    saleStartsOn: sale?.startsOn ?? null,
    saleEndsOn: sale?.endsOn ?? null,
  };
}

/** A sale as staff entered it, as stored; 400 for what fabric cannot cost per 10 cm. */
export function storedSale(
  measure: Measure,
  input: VariantSaleInput | null,
  pointer = '/sale',
): StoredSale | null {
  if (input === null) return null;
  const { amount } = input.price;
  if (measure === 'length' && amount % STEPS_PER_METRE !== 0) {
    throw new ValidationProblemException([
      {
        in: 'body',
        pointer: `${pointer}/price/amount`,
        code: 'custom',
        detail: 'A price per metre is a multiple of 10 kopiykas',
      },
    ]);
  }
  return {
    amount: measure === 'length' ? pricePerStep(amount) : amount,
    startsOn: input.startsOn,
    endsOn: input.endsOn,
  };
}

const hasEnded = (sale: StoredSale) => sale.endsOn < shopDay();
const isSame = (one: StoredSale, other: StoredSale | null) =>
  one.amount === other?.amount && one.startsOn === other.startsOn && one.endsOn === other.endsOn;

/**
 * The sale a variant keeps next to its normal price; 409 when the two do not fit. An ended sale
 * is only a record: it goes when a new normal price is not above it, and is no reason to refuse.
 */
export function saleBeside(
  priceAmount: number,
  sale: StoredSale | null,
  before: StoredSale | null = null,
): StoredSale | null {
  if (sale === null) return null;
  const ended = hasEnded(sale);
  if (ended && !isSame(sale, before)) {
    throw conflict('sale_over', "The sale's last day is in the past.");
  }
  if (sale.amount < priceAmount) return sale;
  if (ended) return null;
  throw conflict('sale_not_lower', 'The price of a sale is lower than the normal price.');
}

/** Whether a variant's sale, on or planned, would not be lower than this normal price. */
export function blocksPrice(row: SaleColumns, priceAmount: number): boolean {
  const sale = openSaleOf(row);
  return sale !== null && sale.amount >= priceAmount;
}

/** The sale that is on or planned. */
export function openSaleOf(row: SaleColumns): StoredSale | null {
  const sale = storedSaleOf(row);
  return sale === null || hasEnded(sale) ? null : sale;
}

/** Whether one of these is on sale or will be: then the shop's link to its sales depends on them. */
export function haveSale(rows: readonly SaleColumns[]): boolean {
  return rows.some((row) => openSaleOf(row) !== null);
}

export function toVariantSale(
  row: SaleColumns & { readonly measure: Measure; readonly currency: string },
): VariantSale | null {
  const sale = storedSaleOf(row);
  if (sale === null) return null;
  const { currency } = row;
  const today = shopDay();
  return {
    price: { amount: sale.amount, currency },
    pricePerMetre:
      row.measure === 'length' ? { amount: pricePerMetre(sale.amount), currency } : null,
    startsOn: sale.startsOn,
    endsOn: sale.endsOn,
    state: today < sale.startsOn ? 'planned' : today > sale.endsOn ? 'ended' : 'active',
  };
}

/** What customers see of a sale; both prices for the same quantity. */
export function toProductSale(
  { current, normal, currency }: { current: number; normal: number; currency: string },
  endsOn: string | null,
): ProductSale | null {
  if (endsOn === null || current >= normal) return null;
  return {
    oldPrice: { amount: normal, currency },
    percent: Math.floor(((normal - current) * 100) / normal),
    endsOn,
  };
}
