import {
  compositionInputSchema,
  densityGsmSchema,
  patternSchema,
  PRODUCT_TEXT_COLORS_MAX,
  productTextRequestSchema,
  productTextSchema,
  widthCmSchema,
} from '@shop/contracts';
import type {
  AdminProduct,
  ProductText,
  ProductTextAction,
  ProductTextRequest,
} from '@shop/contracts';

import { post } from '../assistant/post';
import type { CategoryOption } from '../categories/category-tree';
import { typedIn } from './form-input';
import { detailsInput } from './product-details-input';
import { PRODUCT_FIELDS } from './product-form-state';

export const HINT_FIELD = 'textHint';

export type ProductTextProblem =
  | 'no_name'
  | 'no_description'
  | 'invalid'
  | 'limit'
  | 'refused'
  | 'too_long'
  | 'signed_out'
  | 'unavailable';

export type SuggestedText =
  | { readonly ok: true; readonly text: ProductText }
  | { readonly ok: false; readonly problem: ProductTextProblem };

/**
 * What the form says at this moment, saved or not. A detail that is only half typed, such as a
 * composition that is not 100% yet, is left out: the text must not repeat it.
 */
export function productTextRequest(
  action: ProductTextAction,
  form: FormData,
  { variants }: Pick<AdminProduct, 'variants'>,
  categories: readonly CategoryOption[],
) {
  const typed = typedIn(form, PRODUCT_FIELDS);
  const details = detailsInput(typed);
  const hint = typedIn(form, [HINT_FIELD])[HINT_FIELD];
  const colors = variants.flatMap(({ attributes }) => attributes.color ?? []);
  return {
    action,
    product: {
      name: typed.nameUk,
      category: categories.find(({ id }) => id === typed.categoryId)?.name,
      composition: compositionInputSchema.safeParse(details.composition).data,
      widthCm: widthCmSchema.safeParse(details.widthCm).data,
      densityGsm: densityGsmSchema.safeParse(details.densityGsm).data,
      pattern: patternSchema.safeParse(details.pattern).data,
      colors: [...new Set(colors)].slice(0, PRODUCT_TEXT_COLORS_MAX),
    },
    ...(action !== 'write' && typed.descriptionUk !== '' && { description: typed.descriptionUk }),
    ...(action === 'write' && hint !== '' && { hint }),
  };
}

export async function suggestText(
  request: ReturnType<typeof productTextRequest> & Pick<ProductTextRequest, 'into'>,
): Promise<SuggestedText> {
  const { action, product, description } = request;
  if (product.name === '') return { ok: false, problem: 'no_name' };
  if (description === undefined && (action === 'improve' || action === 'shorten')) {
    return { ok: false, problem: 'no_description' };
  }
  const checked = productTextRequestSchema.safeParse(request);
  if (!checked.success) return { ok: false, problem: 'invalid' };
  try {
    const response = await post('/api/assistant/product-texts', checked.data);
    if (response.type === 'opaqueredirect') return { ok: false, problem: 'signed_out' };
    const answer: unknown = await response.json();
    if (response.ok) return { ok: true, text: productTextSchema.parse(answer) };
    return { ok: false, problem: problemOf(response.status, (answer as { code?: string }).code) };
  } catch {
    return { ok: false, problem: 'unavailable' };
  }
}

function problemOf(status: number, code: string | undefined): ProductTextProblem {
  if (code === 'text_refused') return 'refused';
  if (code === 'text_too_long') return 'too_long';
  if (status === 429) return 'limit';
  return status === 401 || status === 403 ? 'signed_out' : 'unavailable';
}
