import type { Locale, ProductVariant } from '@shop/contracts';
import { Badge, Button, buttonVariants, formatMoney } from '@shop/ui';
import { useTranslations } from 'next-intl';

import { Link } from '../i18n/navigation';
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

/**
 * The selected variant's price, availability and attributes, the variant picker, and the
 * (not yet available) add-to-cart button. Prices and availability are shown as the API sent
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
  const attributes = Object.entries(selected.attributes);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-3xl font-semibold">{formatMoney(selected.price, locale)}</p>
        <Badge variant={selected.inStock ? 'secondary' : 'outline'}>
          {selected.inStock ? t('inStock') : t('outOfStock')}
        </Badge>
      </div>
      <p className="text-sm text-muted-foreground">{t('sku', { sku: selected.sku })}</p>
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
                  className={buttonVariants({
                    variant: variant.id === selected.id ? 'default' : 'outline',
                    size: 'sm',
                  })}
                >
                  {variantLabel(variant)}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      )}
      {attributes.length > 0 && (
        // Attribute names are shown as stored until the catalog has translated labels for them.
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          {attributes.map(([name, value]) => (
            <div key={name} className="contents">
              <dt className="text-muted-foreground">{name}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      <div className="flex flex-col items-start gap-1">
        {/* The cart arrives in its own pull request; until then the button does nothing. */}
        <Button disabled aria-describedby="add-to-cart-note">
          {t('addToCart')}
        </Button>
        <p id="add-to-cart-note" className="text-sm text-muted-foreground">
          {t('cartSoon')}
        </p>
      </div>
      <p className="text-sm">{t('delivery')}</p>
    </div>
  );
}
