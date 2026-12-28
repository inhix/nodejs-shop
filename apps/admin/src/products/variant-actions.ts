'use server';

import {
  adminVariantSchema,
  lengthQuantitySchema,
  measureSchema,
  setStockRequestSchema,
  STEPS_PER_METRE,
  updateVariantRequestSchema,
  uuidInputSchema,
  variantInputSchema,
  variantStockSchema,
} from '@shop/contracts';
import type { Measure } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { refresh } from 'next/cache';
import { z } from 'zod';

import { getApiClient } from '../api-client';
import { refusalFrom } from '../orders/api-refusal';
import { isDay } from '../orders/kyiv-day';
import { kopiykasOf } from '../staff/kopiykas';
import { errorsOf, targetSchema, typedIn } from './form-input';
import {
  quantityOf,
  STOCK_FIELDS,
  stockProblemOf,
  VARIANT_FIELDS,
  variantInput,
  variantProblemOf,
} from './variant-input';
import type {
  StockFormState,
  TypedVariant,
  VariantDeleteState,
  VariantField,
  VariantFieldProblem,
  VariantFormState,
} from './variant-input';

/** Saves the variant named by `id`, or adds one to the product named by `productId` (#465). */
export async function saveVariant(
  _previous: VariantFormState,
  form: FormData,
): Promise<VariantFormState> {
  const typed = typedIn(form, VARIANT_FIELDS);
  const measure = measureSchema.safeParse(form.get('measure'));
  if (!measure.success) return { problem: 'generic', typed };
  const input = variantInput(measure.data, typed);
  const saleAmount = input.sale?.price.amount ?? 0;
  // The API stores a price per 10 cm, so it needs whole kopiykas for them (ADR 0032).
  if (measure.data === 'length' && saleAmount % STEPS_PER_METRE !== 0) {
    return { errors: { salePrice: 'price_step' }, typed };
  }
  const send = form.has('id') ? updateVariant(form, input) : addVariant(form, measure.data, input);
  const { issues, refusal } = await send;
  if (issues !== undefined) {
    return {
      errors: errorsOf(issues, (path) => variantFieldAt(path, measure.data, typed)),
      typed,
    };
  }
  refresh();
  if (refusal === undefined) return { saved: true };
  const field = REFUSED_FIELDS[refusal];
  return field === undefined
    ? { problem: variantProblemOf(refusal), typed }
    : { errors: { [field]: refusal }, typed };
}

type VariantBody = ReturnType<typeof variantInput>;

/** What stopped a save: wrong fields, or the API's code. */
interface Outcome {
  readonly issues?: readonly z.core.$ZodIssue[];
  readonly refusal?: string;
}

async function addVariant(form: FormData, measure: Measure, input: VariantBody): Promise<Outcome> {
  const productId = uuidInputSchema.safeParse(form.get('productId'));
  if (!productId.success) return { refusal: 'generic' };
  const body = variantInputSchema.safeParse({ measure, ...input });
  if (!body.success) return { issues: body.error.issues };
  const client = await getApiClient();
  const added = await load(adminVariantSchema, () =>
    client.POST('/admin/products/{id}/variants', {
      params: { path: { id: productId.data } },
      body: body.data,
    }),
  );
  return added.ok ? {} : { refusal: added.error.code };
}

async function updateVariant(form: FormData, input: VariantBody): Promise<Outcome> {
  const target = targetSchema.safeParse({ id: form.get('id'), version: form.get('version') });
  if (!target.success) return { refusal: 'generic' };
  const { id, version } = target.data;
  const body = updateVariantRequestSchema.safeParse({ version, ...input });
  if (!body.success) return { issues: body.error.issues };
  const client = await getApiClient();
  const saved = await load(adminVariantSchema, () =>
    client.PATCH('/admin/variants/{id}', { params: { path: { id } }, body: body.data }),
  );
  return saved.ok ? {} : { refusal: saved.error.code };
}

/** The API's refusals that are about one field; each is also that field's message. */
const REFUSED_FIELDS: Readonly<Partial<Record<string, VariantField>>> = {
  duplicate_variant: 'color',
  sku_taken: 'sku',
  sale_not_lower: 'salePrice',
  sale_over: 'saleEndsOn',
};

function variantFieldAt(
  path: string,
  measure: Measure,
  typed: TypedVariant,
): readonly [VariantField, VariantFieldProblem] {
  if (path === 'sku') return ['sku', typed.sku === '' ? 'sku_required' : 'sku_format'];
  if (path.startsWith('price')) {
    const step = measure === 'length' && kopiykasOf(typed.price) !== null;
    return ['price', step ? 'price_step' : 'price_format'];
  }
  if (path === 'sale.startsOn') return ['saleStartsOn', 'day_required'];
  if (path === 'sale.endsOn') {
    return ['saleEndsOn', isDay(typed.saleEndsOn) ? 'ends_before' : 'day_required'];
  }
  if (path.startsWith('sale')) return ['salePrice', 'price_format'];
  if (path.startsWith('colorFamilies')) return ['secondFamily', 'family_twice'];
  if (path === 'swatchHex') return ['swatchHex', 'swatch_format'];
  if (path === 'minQuantity' || path === 'quantityStep') {
    // A smallest cut that is a length by itself was refused for not fitting its step.
    const cut = lengthQuantitySchema.safeParse(quantityOf('length', typed[path]));
    return [path, cut.success ? 'min_off_step' : 'length_format'];
  }
  if (path === 'attributes.color') return ['color', 'option_invalid'];
  if (path === 'attributes.size') return ['size', 'option_invalid'];
  return ['other', 'option_invalid'];
}

/** Deletes a variant; the API keeps the product's last one. */
export async function deleteVariant(
  _previous: VariantDeleteState,
  form: FormData,
): Promise<VariantDeleteState> {
  const target = targetSchema.safeParse({ id: form.get('id'), version: form.get('version') });
  if (!target.success) return { problem: 'generic' };
  const { id, version } = target.data;
  const client = await getApiClient();
  const refusal = await refusalFrom(() =>
    client.DELETE('/admin/variants/{id}', { params: { path: { id }, query: { version } } }),
  );
  refresh();
  return refusal === null ? {} : { problem: variantProblemOf(refusal) };
}

const stockTargetSchema = z.object({
  id: uuidInputSchema,
  measure: measureSchema,
  /** Of the stock the page showed: the API refuses the change when the stock changed since. */
  version: z.coerce.number(),
});

/** Sets how much of a variant is free to sell, with the reason (#465). The API adds the reserved. */
export async function setStock(_previous: StockFormState, form: FormData): Promise<StockFormState> {
  const typed = typedIn(form, STOCK_FIELDS);
  const target = stockTargetSchema.safeParse({
    id: form.get('id'),
    measure: form.get('measure'),
    version: form.get('version'),
  });
  if (!target.success) return { problem: 'generic', typed };
  const { id, measure, version } = target.data;
  const body = setStockRequestSchema.safeParse({
    version,
    available: quantityOf(measure, typed.available),
    reason: typed.reason,
  });
  if (!body.success) {
    const errors = errorsOf(body.error.issues, (path) =>
      path === 'reason'
        ? (['reason', 'reason_required'] as const)
        : (['available', measure === 'length' ? 'length_format' : 'pieces_format'] as const),
    );
    return { errors, typed };
  }
  const client = await getApiClient();
  const saved = await load(variantStockSchema, () =>
    client.PUT('/admin/variants/{id}/stock', { params: { path: { id } }, body: body.data }),
  );
  refresh();
  return saved.ok ? { saved: true } : { problem: stockProblemOf(saved.error.code), typed };
}
