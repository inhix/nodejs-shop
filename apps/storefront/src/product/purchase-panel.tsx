import type { Locale, ProductVariant } from '@shop/contracts';
import { cn, formatMoney, perMetre } from '@shop/ui';
import { useTranslations } from 'next-intl';

import { AddToCart } from '../cart/add-to-cart';
import { Link } from '../i18n/navigation';
import { ShopFactsList } from '../site/shop-facts';
import type { FabricLength } from './length-picker';
import { selectVariant, VARIANT_PARAM } from './select-variant';

interface PurchasePanelProps {
  /** `/product/<slug>`, without the locale prefix: the variant links add `?variant=`. */
  productPath: string;
  variants: readonly ProductVariant[];
  /** The `?variant=` value; `null` picks the default variant. */
  requestedVariantId: string | null;
  locale: Locale;
}

/** A variant's name in the picker: its attribute values, or its SKU when it has none. */
function variantLabel(variant: ProductVariant): string {
  const values = Object.values(variant.attributes);
  return values.length > 0 ? values.join(' / ') : variant.sku;
}

/** What the length picker needs for a fabric variant; `null` for a piece. */
function fabricLength(variant: ProductVariant): FabricLength | null {
  if (variant.measure !== 'length' || variant.pricePerMetre === null) return null;
  return {
    rule: {
      measure: variant.measure,
      minQuantity: variant.minQuantity,
      quantityStep: variant.quantityStep,
    },
    unitPrice: variant.price,
    pricePerMetre: variant.pricePerMetre,
  };
}

/**
 * The selected variant's price, availability and SKU, the variant picker, the add-to-cart
 * button and the shop's facts, in E1 (#361). Prices and availability are shown as the API sent
 * them. Renders on the server too: the page shows it with the default variant until the
 * browser reads `?variant=`.
 */
export function PurchasePanel({
  productPath,
  variants,
  requestedVariantId,
  locale,
}: PurchasePanelProps) {
  const t = useTranslations('Product');
  const selected = selectVariant(variants, requestedVariantId);
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <p className="text-3xl font-bold tabular-nums">
          {selected.measure === 'length' && selected.pricePerMetre !== null ? (
            <>
              {formatMoney(selected.pricePerMetre, locale)}
              <span className="text-xl font-semibold">{perMetre(locale)}</span>
            </>
          ) : (
            formatMoney(selected.price, locale)
          )}
        </p>
        <p
          className={cn(
            'text-sm font-semibold',
            selected.inStock ? 'text-label' : 'text-muted-foreground',
          )}
        >
          {selected.inStock ? t('inStock') : t('outOfStock')}
        </p>
      </div>
      {variants.length > 1 && (
        <nav aria-label={t('variants')}>
          <ul className="flex flex-wrap gap-2">
            {variants.map((variant) => (
              <li key={variant.id}>
                <Link
                  href={{ pathname: productPath, query: { [VARIANT_PARAM]: variant.id } }}
                  replace
                  scroll={false}
                  aria-current={variant.id === selected.id ? 'true' : undefined}
                  // The chosen one has an ink border and bold text: red is for actions (#361).
                  className={cn(
                    'inline-flex h-10 items-center border px-4 text-sm',
                    variant.id === selected.id
                      ? 'border-2 border-foreground font-semibold'
                      : 'border-border hover:border-foreground',
                  )}
                >
                  {variant.swatchHex !== null && (
                    // The colour's shade beside its name (ADR 0033); the name says it in words.
                    <span
                      aria-hidden="true"
                      style={{ backgroundColor: variant.swatchHex }}
                      className="mr-2 size-4 border border-border"
                    />
                  )}
                  {variantLabel(variant)}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      )}
      {/* The attribute names stay off the page until they have translated labels (#344). */}
      {/* Keyed by variant: choosing another one starts without the last one's message. */}
      <AddToCart
        key={selected.id}
        variantId={selected.id}
        inStock={selected.inStock}
        locale={locale}
        length={fabricLength(selected)}
      />
      <p className="font-mono text-xs text-muted-foreground">{t('sku', { sku: selected.sku })}</p>
      <ShopFactsList />
    </div>
  );
}
