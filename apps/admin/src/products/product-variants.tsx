'use client';

import type { AdminProduct, AdminVariant } from '@shop/contracts';
import { Button } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { PanelBox } from './panel-box';
import { StockForm } from './stock-form';
import { useProductWords } from './use-product-words';
import { VariantDelete } from './variant-delete';
import { VariantForm } from './variant-form';

const PANELS = ['edit', 'stock', 'delete'] as const;
type Panel = (typeof PANELS)[number];

/** The form that is open: one at a time, so the fields' names stay unique on the page. */
type Open = { readonly panel: Panel; readonly id: string } | { readonly panel: 'add' } | null;

/** The product's variants with their stock, and the forms to change them (#465). */
export function ProductVariants({ product }: { product: AdminProduct }) {
  const t = useTranslations('Product');
  const [open, setOpen] = useState<Open>(null);
  const { variants } = product;
  const adding = open?.panel === 'add';
  return (
    <section aria-labelledby="product-variants" className="flex flex-col gap-2 text-sm">
      <h2 id="product-variants" className="text-lg font-semibold">
        {t('variants')}
      </h2>
      <ul className="flex flex-col divide-y border-y border-t-foreground">
        {variants.map((variant) => (
          <VariantItem
            key={variant.id}
            variant={variant}
            only={variants.length === 1}
            panel={open !== null && 'id' in open && open.id === variant.id ? open.panel : null}
            onOpen={(panel) => {
              setOpen(panel === null ? null : { panel, id: variant.id });
            }}
          />
        ))}
      </ul>
      <Button
        type="button"
        variant="outline"
        className="mt-2 h-10 self-start px-4"
        aria-expanded={adding}
        onClick={() => {
          setOpen(adding ? null : { panel: 'add' });
        }}
      >
        {t('addVariant')}
      </Button>
      {adding && (
        <PanelBox>
          <VariantForm
            productId={product.id}
            measure={variants[0]?.measure ?? 'piece'}
            round={variants.length}
          />
        </PanelBox>
      )}
    </section>
  );
}

interface VariantItemProps {
  variant: AdminVariant;
  /** The product's only variant cannot be deleted. */
  only: boolean;
  panel: Panel | null;
  onOpen: (panel: Panel | null) => void;
}

function VariantItem({ variant, only, panel, onOpen }: VariantItemProps) {
  const t = useTranslations('Product');
  const { amount, money, price, day } = useProductWords();
  const { measure, stock, sku, sale, swatchHex, waiting } = variant;
  const name = Object.values(variant.attributes).join(', ') || t('onlyVariant');
  return (
    <li className="flex flex-col gap-3 py-3">
      <div className="flex justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2 font-medium">
            {swatchHex !== null && (
              <span
                aria-hidden
                className="size-4 shrink-0 border"
                style={{ backgroundColor: swatchHex }}
              />
            )}
            <span className="min-w-0 break-words">{name}</span>
          </div>
          <div className="break-words text-muted-foreground">{sku}</div>
        </div>
        <div className="shrink-0 text-right tabular-nums">
          <div className="font-medium">{price(variant)}</div>
          {sale !== null && (
            <div className={sale.state === 'active' ? 'font-medium' : 'text-muted-foreground'}>
              {t(`sale.${sale.state}`, {
                price: money(sale.pricePerMetre ?? sale.price, measure),
                from: day(sale.startsOn),
                to: day(sale.endsOn),
              })}
            </div>
          )}
          <div>{t('available', { amount: amount(measure, stock.available) })}</div>
          {stock.reserved > 0 && (
            <div className="text-muted-foreground">
              {t('reserved', { amount: amount(measure, stock.reserved) })}
            </div>
          )}
          {waiting > 0 && <div className="font-medium">{t('waiting', { count: waiting })}</div>}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {PANELS.filter((option) => option !== 'delete' || !only).map((option) => (
          <Button
            key={option}
            type="button"
            variant="outline"
            aria-expanded={panel === option}
            aria-label={t(`panelNames.${option}`, { sku })}
            onClick={() => {
              onOpen(panel === option ? null : option);
            }}
          >
            {t(`panels.${option}`)}
          </Button>
        ))}
      </div>
      {panel !== null && (
        <PanelBox>
          {panel === 'edit' && (
            <VariantForm productId={variant.productId} measure={measure} variant={variant} />
          )}
          {panel === 'stock' && <StockForm variant={variant} />}
          {panel === 'delete' && <VariantDelete variant={variant} />}
        </PanelBox>
      )}
    </li>
  );
}
