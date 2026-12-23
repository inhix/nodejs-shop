import type {
  AdminProductDetails,
  Locale,
  Measure,
  ProductDetails,
  ProductDetailsInput,
} from '@shop/contracts';
import { fibreGroup, sortComposition } from '@shop/contracts';
import { eq } from 'drizzle-orm';

import type { DbExecutor, Transaction } from '../database/drizzle.js';
import { ValidationProblemException } from '../http/validation.js';
import { productDetails } from './catalog.schema.js';
import { resolveText } from './store-catalog.service.js';

/**
 * A product's details (ADR 0033): one row per product while it has any. Staff send them whole;
 * the composition is kept largest share first, with the fibre group the filter reads.
 */

/** The details as stored, without the product and timestamps; `null` when there are none. */
export type StoredDetails = Omit<AdminProductDetails, 'fibreGroup'>;

const DETAIL_COLUMNS = {
  composition: productDetails.composition,
  fibreGroup: productDetails.fibreGroup,
  widthCm: productDetails.widthCm,
  densityGsm: productDetails.densityGsm,
  pattern: productDetails.pattern,
  care: productDetails.care,
  extra: productDetails.extra,
};

/** What staff sent, as it is stored; `null` when every field is empty. */
export function storedDetails(input: ProductDetailsInput | null): StoredDetails | null {
  if (input === null) return null;
  const details: StoredDetails = {
    composition: sortComposition(input.composition ?? []),
    widthCm: input.widthCm,
    densityGsm: input.densityGsm,
    pattern: input.pattern,
    care: input.care,
    extra: input.extra,
  };
  const empty =
    details.composition.length === 0 &&
    details.widthCm === null &&
    details.densityGsm === null &&
    details.pattern === null &&
    details.care === null &&
    details.extra.length === 0;
  return empty ? null : details;
}

/** 400 for width or density on a product sold by the piece (decision 8). */
export function assertDetailsFitMeasure(measure: Measure, details: StoredDetails | null): void {
  if (measure === 'length' || details === null) return;
  const misplaced = (['widthCm', 'densityGsm'] as const).filter((field) => details[field] !== null);
  if (misplaced.length === 0) return;
  throw new ValidationProblemException(
    misplaced.map((field) => ({
      in: 'body' as const,
      pointer: `/details/${field}`,
      code: 'not_sold_by_length',
      detail: 'Only fabric sold by length has a width and a density.',
    })),
  );
}

/** Replaces the product's details: writes the row, or removes it when there are none. */
export async function writeDetails(
  tx: Transaction,
  productId: string,
  details: StoredDetails | null,
): Promise<void> {
  if (details === null) {
    await tx.delete(productDetails).where(eq(productDetails.productId, productId));
    return;
  }
  const values = {
    ...details,
    fibreGroup: details.composition.length === 0 ? null : fibreGroup(details.composition),
  };
  await tx
    .insert(productDetails)
    .values({ productId, ...values })
    .onConflictDoUpdate({ target: productDetails.productId, set: values });
}

export async function adminDetailsOf(
  executor: DbExecutor,
  productId: string,
): Promise<AdminProductDetails | null> {
  const [row] = await executor
    .select(DETAIL_COLUMNS)
    .from(productDetails)
    .where(eq(productDetails.productId, productId));
  return row ?? null;
}

/** The stored part of the details, to compare and to record in the audit log. */
export function withoutGroup(details: AdminProductDetails | null): StoredDetails | null {
  if (details === null) return null;
  return {
    composition: details.composition,
    widthCm: details.widthCm,
    densityGsm: details.densityGsm,
    pattern: details.pattern,
    care: details.care,
    extra: details.extra,
  };
}

export function toStoreDetails(details: AdminProductDetails, locale: Locale): ProductDetails {
  return {
    ...details,
    care: details.care === null ? null : resolveText(details.care, locale),
    extra: details.extra.map((row) => ({
      label: resolveText(row.label, locale),
      value: resolveText(row.value, locale),
    })),
  };
}
