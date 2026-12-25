'use client';

import type { AdminOrderSummary, WaybillPrintFormat } from '@shop/contracts';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { PrintForm } from './print-form';
import { WaybillTable } from './waybill-table';

/** Nova Poshta has made the waybill and the parcel is still with the shop. */
const printable = ({ shipment }: AdminOrderSummary) => shipment?.status === 'created';

interface PrintableTableProps {
  orders: readonly AdminOrderSummary[];
  format: WaybillPrintFormat;
}

/**
 * The parcels ready to hand over, all chosen for printing until staff take some out (#440). What is
 * taken out is what is kept, so a waybill made meanwhile is chosen too.
 */
export function PrintableTable({ orders, format }: PrintableTableProps) {
  const t = useTranslations('PrintWaybills');
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const all = orders.filter(printable).map(({ id }) => id);
  const chosen = all.filter((id) => !left.has(id));
  const leaveOut = (ids: readonly string[], out: boolean) => {
    setLeft((now) => new Set(out ? [...now, ...ids] : [...now].filter((id) => !ids.includes(id))));
  };
  return (
    <div className="flex flex-col gap-4">
      {all.length > 0 && (
        <>
          <PrintForm orderIds={chosen} format={format} counted />
          <label className="flex items-center gap-3 self-start py-1 text-sm">
            <input
              type="checkbox"
              className="size-5"
              checked={chosen.length === all.length}
              ref={(box) => {
                if (box !== null) {
                  box.indeterminate = chosen.length > 0 && chosen.length < all.length;
                }
              }}
              onChange={({ target }) => {
                leaveOut(all, !target.checked);
              }}
            />
            {t('all')}
          </label>
        </>
      )}
      <WaybillTable
        orders={orders}
        choice={(order) =>
          printable(order) && (
            <input
              type="checkbox"
              className="size-5"
              aria-label={t('one', { number: String(order.number) })}
              checked={!left.has(order.id)}
              onChange={({ target }) => {
                leaveOut([order.id], !target.checked);
              }}
            />
          )
        }
      />
    </div>
  );
}
