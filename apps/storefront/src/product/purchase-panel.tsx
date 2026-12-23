import type { Locale, Money, ProductVariant } from '@shop/contracts';
import { cn, formatMoney, perMetre } from '@shop/ui';
import { useTranslations } from 'next-intl';

import { AddSample } from '../cart/add-sample';
import { AddToCart } from '../cart/add-to-cart';
import { Link } from '../i18n/navigation';
import { ShopFactsList } from '../site/shop-facts';
import type { FabricLength } from './length-picker';
import type { VariantDimension } from './select-variant';
import { selectVariant, VARIANT_PARAM, variantDimensions } from './select-variant';

interface PurchasePanelProps {
  /** `/product/<slug>`, without the locale prefix: the variant links add `?variant=`. */
  productPath: string;
  variants: readonly ProductVariant[];
  /** The `?variant=` value; `null` picks the default variant. */
  requestedVariantId: string | null;
  locale: Locale;
  /** What a sample of any colour costs (ADR 0034); `null`: no samples. */
  samplePrice: Money | null;
  /** For the phone's purchase bar (#383). */
  productName: string;
}

/** Attributes whose name the page says ("Колір: синій"); others show their values alone. */
const NAMED_ATTRIBUTES = ['color', 'size'] as const;

function isNamed(key: string): key is (typeof NAMED_ATTRIBUTES)[number] {
  return (NAMED_ATTRIBUTES as readonly string[]).includes(key);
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
  samplePrice,
  productName,
}: PurchasePanelProps) {
  const t = useTranslations('Product');
  const selected = selectVariant(variants, requestedVariantId);
  const dimensions = variantDimensions(variants, selected);
  const values = Object.values(selected.attributes);
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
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
      {dimensions.map((dimension) => (
        <OptionPicker
          key={dimension.key}
          dimension={dimension}
          productPath={productPath}
          label={isNamed(dimension.key) ? t(`options.${dimension.key}`) : null}
        />
      ))}
      {/* Keyed by variant: choosing another one starts without the last one's message. */}
      <AddToCart
        key={selected.id}
        variantId={selected.id}
        inStock={selected.inStock}
        locale={locale}
        length={fabricLength(selected)}
        price={selected.price}
        summary={values.length > 0 ? `${productName} · ${values.join(' / ')}` : productName}
      />
      {/* Offered while the colour can be bought (ADR 0034). */}
      {samplePrice !== null && selected.inStock && (
        <AddSample
          key={`sample-${selected.id}`}
          variantId={selected.id}
          price={samplePrice}
          locale={locale}
        />
      )}
      <p className="font-mono text-xs text-muted-foreground">{t('sku', { sku: selected.sku })}</p>
      <ShopFactsList />
    </div>
  );
}

/**
 * One attribute's choices (#383): colour squares when the variants have shades, otherwise
 * buttons, under "Колір: синій" for the attributes the page names. Each is a link to the variant
 * it opens (`?variant=`), so choosing works before scripts load; a sold-out one is struck out.
 */
function OptionPicker({
  dimension,
  productPath,
  label,
}: {
  dimension: VariantDimension;
  productPath: string;
  label: string | null;
}) {
  const t = useTranslations('Product');
  const squares = dimension.options.every((option) => option.swatchHex !== null);
  const name = label ?? dimension.key;
  return (
    <nav aria-label={name} className="flex flex-col gap-2.5">
      {label !== null && (
        <p className="text-[0.9375rem]">
          <span className="font-semibold">{label}:</span> {dimension.selectedValue}
        </p>
      )}
      <ul className={cn('flex flex-wrap', squares ? 'gap-3 p-0.5' : 'gap-2')}>
        {dimension.options.map((option) => (
          <li key={option.value}>
            <Link
              href={{ pathname: productPath, query: { [VARIANT_PARAM]: option.variantId } }}
              replace
              scroll={false}
              aria-current={option.selected ? 'true' : undefined}
              aria-label={
                squares || !option.inStock
                  ? `${option.value}${option.inStock ? '' : `, ${t('outOfStock').toLowerCase()}`}`
                  : undefined
              }
              title={squares ? option.value : undefined}
              // The chosen one has an ink ring or border and bold text: red is for actions (#361).
              className={cn(
                squares
                  ? 'block size-11 border border-border'
                  : 'inline-flex h-11 min-w-12 items-center justify-center border px-4 text-sm',
                squares && option.selected && 'outline-2 outline-offset-2 outline-foreground',
                !squares &&
                  (option.selected
                    ? 'border-2 border-foreground font-semibold'
                    : 'border-border hover:border-foreground'),
                !option.inStock && 'text-muted-foreground line-through opacity-60',
              )}
              style={
                squares && option.swatchHex !== null
                  ? { backgroundColor: option.swatchHex }
                  : undefined
              }
            >
              {!squares && option.value}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
