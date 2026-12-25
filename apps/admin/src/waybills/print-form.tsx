import { WAYBILL_PRINT_FORMATS } from '@shop/contracts';
import type { WaybillPrintFormat } from '@shop/contracts';
import { Button } from '@shop/ui';
import { useTranslations } from 'next-intl';

import { SelectField } from '../staff/select-field';

interface PrintFormProps {
  orderIds: readonly string[];
  /** What this browser printed last. */
  format: WaybillPrintFormat;
  /** The button's text says how many; an order's own page needs no number. */
  counted?: boolean;
}

/** Opens the PDF to print in a new tab (#440), so the page stays as it is. */
export function PrintForm({ orderIds, format, counted = false }: PrintFormProps) {
  const t = useTranslations('PrintWaybills');
  return (
    <form
      action="/api/waybills/print"
      method="get"
      target="_blank"
      className="flex flex-wrap items-end gap-3"
    >
      {orderIds.map((id) => (
        <input key={id} type="hidden" name="orderId" value={id} />
      ))}
      <div className="w-full max-w-xs">
        <SelectField name="format" label={t('format')} value={format}>
          {WAYBILL_PRINT_FORMATS.map((name) => (
            <option key={name} value={name}>
              {t(`formats.${name}`)}
            </option>
          ))}
        </SelectField>
      </div>
      <Button type="submit" className="h-10 px-4" disabled={orderIds.length === 0}>
        {counted ? t('printSome', { count: orderIds.length }) : t('print')}
      </Button>
      <p className="w-full text-sm text-muted-foreground">{t('newTab')}</p>
    </form>
  );
}
