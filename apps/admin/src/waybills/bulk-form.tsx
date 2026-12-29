'use client';

import type { AdminOrderSummary } from '@shop/contracts';
import { Alert, AlertDescription, Button, FormField, formatMoney } from '@shop/ui';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { OrderLink } from '../orders/order-link';
import { PhoneLink } from '../orders/phone-link';
import { keepingTyped } from '@shop/next-session/lost-answer';
import { ANSWER, useAnswerFocus } from '../staff/use-answer-focus';
import { createWaybills } from './bulk-actions';
import { commonField, numberField, orderField, SIZE_FIELDS } from './bulk-state';
import type { BulkState } from './bulk-state';
import { waybillsHref } from './waybills-view';

const send = keepingTyped<BulkState>(createWaybills, (form) => ({
  problem: 'unavailable',
  typed: Object.fromEntries(
    Array.from(form).flatMap(([name, value]) => (typeof value === 'string' ? [[name, value]] : [])),
  ),
}));

interface BulkFormProps {
  orders: readonly AdminOrderSummary[];
  /** Said when there are no orders. */
  empty: string;
}

/**
 * Waybills for several packed orders at once (#439): sizes once for all, a weight for each. Stays
 * on the page when its last order is done, so the result is still shown.
 */
export function BulkForm({ orders, empty }: BulkFormProps) {
  const t = useTranslations('BulkWaybills');
  const locale = useLocale();
  const tParcel = useTranslations('Waybill');
  const tOrders = useTranslations('Orders');
  const [state, run, pending] = useActionState(send, {});
  const area = useAnswerFocus<HTMLDivElement>(state, pending);
  const problemWith = (name: string, kind: 'weightKg' | (typeof SIZE_FIELDS)[number]) => {
    if (state.heavy?.includes(name)) return t('heavy');
    return state.invalid?.includes(name) ? tParcel(`invalid.${kind}`) : undefined;
  };
  const field = (name: string, kind: 'weightKg' | (typeof SIZE_FIELDS)[number]) => ({
    name,
    label: tParcel(`fields.${kind}`),
    inputMode: kind === 'weightKg' ? ('decimal' as const) : ('numeric' as const),
    autoComplete: 'off',
    defaultValue: state.typed?.[name],
    error: problemWith(name, kind),
  });
  return (
    <div ref={area} className="flex flex-col gap-6">
      <div {...ANSWER} className="outline-none empty:hidden">
        <BulkResult state={state} />
      </div>
      {orders.length === 0 ? (
        <p className="py-8 text-muted-foreground">{empty}</p>
      ) : (
        <form action={run} className="flex flex-col gap-6" noValidate>
          <div role="group" aria-label={t('common')} className="flex max-w-xl flex-col gap-3">
            <p className="font-medium">{t('common')}</p>
            <p className="text-sm text-muted-foreground">{t('advice')}</p>
            <div className="grid grid-cols-3 gap-3">
              {SIZE_FIELDS.map((size) => (
                <FormField key={size} {...field(commonField(size), size)} />
              ))}
            </div>
          </div>
          <ul className="flex flex-col divide-y border-y text-sm">
            {orders.map((order) => {
              const id = order.id;
              const ownSizes = SIZE_FIELDS.some(
                (size) => (state.typed?.[orderField(size, id)] ?? '') !== '',
              );
              return (
                <li key={id} className="grid gap-3 py-4 lg:grid-cols-[1fr_1fr_1fr]">
                  <input type="hidden" name="order" value={id} />
                  <input type="hidden" name={numberField(id)} value={order.number} />
                  <div>
                    <OrderLink order={order} />
                    <div>
                      {order.customer.lastName} {order.customer.firstName}
                    </div>
                    <PhoneLink phone={order.customer.phone} />
                  </div>
                  <div className="text-muted-foreground">
                    <div>{order.city ?? tOrders('noCity')}</div>
                    <div>
                      {formatMoney(order.total, locale)} ·{' '}
                      {tOrders(`methods.${order.paymentMethod}`)}
                    </div>
                  </div>
                  <div
                    role="group"
                    aria-label={t('parcelOf', { number: String(order.number) })}
                    className="flex flex-col gap-3"
                  >
                    <FormField {...field(orderField('weightKg', id), 'weightKg')} />
                    <details open={ownSizes}>
                      <summary className="cursor-pointer py-1 underline underline-offset-4">
                        {t('ownSizes')}
                      </summary>
                      <div className="mt-2 grid grid-cols-3 gap-3">
                        {SIZE_FIELDS.map((size) => (
                          <FormField key={size} {...field(orderField(size, id), size)} />
                        ))}
                      </div>
                    </details>
                  </div>
                </li>
              );
            })}
          </ul>
          <Button type="submit" className="h-10 self-start px-4" disabled={pending}>
            {pending ? t('working') : t('submit')}
          </Button>
        </form>
      )}
    </div>
  );
}

/** What was asked for, what was refused and why; nothing before the first try. */
function BulkResult({ state }: { state: BulkState }) {
  const t = useTranslations('BulkWaybills');
  const tParcel = useTranslations('Waybill');
  const { problem, queued = [], refused = [] } = state;
  if (problem !== undefined) {
    return (
      <Alert role="note" variant="destructive">
        <AlertDescription>
          {problem === 'empty' || problem === 'invalid'
            ? t(`problems.${problem}`)
            : tParcel(`refusals.${problem}`)}
        </AlertDescription>
      </Alert>
    );
  }
  return (
    <div className="flex flex-col gap-2 empty:hidden">
      {queued.length > 0 && (
        <Alert role="note">
          <AlertDescription>
            {t('queued', { orders: queued.map((number) => `№${number}`).join(', ') })}{' '}
            <Link href={waybillsHref({ view: 'ready' })} className="underline underline-offset-4">
              {t('toReady')}
            </Link>
          </AlertDescription>
        </Alert>
      )}
      {refused.length > 0 && (
        <Alert role="note" variant="destructive">
          <AlertDescription>
            <ul>
              {refused.map(({ number, reason }) => (
                <li key={number}>
                  №{number}: {tParcel(`refusals.${reason}`)}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}
