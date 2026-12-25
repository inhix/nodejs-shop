import type { ProductVariant } from '@shop/contracts';

/** The query parameter that picks a variant on the product page: `?variant=<id>`. */
export const VARIANT_PARAM = 'variant';

/**
 * The variant to show: the one named in `?variant=`, otherwise the first that is in stock,
 * otherwise the first. An unknown ID (a variant removed since the link was shared) falls back
 * the same way instead of failing. The API always returns at least one variant.
 */
export function selectVariant<V extends Pick<ProductVariant, 'id' | 'inStock'>>(
  variants: readonly V[],
  requestedId: string | null,
): V {
  const selected =
    variants.find((variant) => variant.id === requestedId) ??
    variants.find((variant) => variant.inStock) ??
    variants[0];
  if (selected === undefined) throw new RangeError('A product has at least one variant');
  return selected;
}

/** One choice of an attribute: its value, the variant it opens, and that variant's state. */
export interface VariantOption {
  /** `null`: the variants without this attribute. */
  value: string | null;
  /** The variant this choice opens. */
  variantId: string;
  selected: boolean;
  /** Whether any variant with this value can be bought, not only the one it opens. */
  inStock: boolean;
  /** The colour's shade, when the variant has one (ADR 0033); always `null` for other attributes. */
  swatchHex: string | null;
}

export interface VariantDimension {
  /** The attribute's key, e.g. `color` or `size`. */
  key: string;
  /** The chosen variant's value of it; `null` when it has none. */
  selectedValue: string | null;
  options: VariantOption[];
}

type OptionVariant = Pick<ProductVariant, 'id' | 'inStock' | 'attributes' | 'swatchHex'>;

/** The attribute that `swatchHex` is the shade of. */
const COLOR_KEY = 'color';

/**
 * The product page's choices (#383): each attribute the variants have, with its values in the
 * order they first appear. A value opens the variant that keeps the other chosen values, or, if
 * there is no such variant, the first in stock with that value, or else the first (#432).
 * Variants that lack an attribute others have are its last choice: without it, no link would
 * lead to them. A product with one variant has no choices.
 */
export function variantDimensions(
  variants: readonly OptionVariant[],
  selected: OptionVariant,
): VariantDimension[] {
  if (variants.length < 2) return [];
  const keys = [...new Set(variants.flatMap((variant) => Object.keys(variant.attributes)))];
  return keys.map((key) => {
    const valueOf = (variant: OptionVariant) => variant.attributes[key] ?? null;
    const all = new Set(variants.map(valueOf));
    const values = [
      ...[...all].filter((value) => value !== null),
      ...(all.has(null) ? [null] : []),
    ];
    const keeps = (variant: OptionVariant) =>
      keys.every(
        (other) => other === key || variant.attributes[other] === selected.attributes[other],
      );
    return {
      key,
      selectedValue: valueOf(selected),
      options: values.map((value) => {
        const withValue = variants.filter((variant) => valueOf(variant) === value);
        const target =
          withValue.find(keeps) ?? withValue.find((variant) => variant.inStock) ?? withValue[0];
        if (target === undefined) throw new RangeError('Every value comes from a variant');
        return {
          value,
          variantId: target.id,
          selected: valueOf(selected) === value,
          inStock: withValue.some((variant) => variant.inStock),
          swatchHex: key === COLOR_KEY ? target.swatchHex : null,
        };
      }),
    };
  });
}
