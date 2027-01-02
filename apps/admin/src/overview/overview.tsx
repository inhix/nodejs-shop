import type { AdminOverview } from '@shop/contracts';
import { ORDER_PROBLEM_FILTERS } from '@shop/contracts';
import { formatMoney } from '@shop/ui';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

import { attentionHref } from '../attention/attention-view';
import { ordersHref } from '../orders/list-query';
import { requestsHref } from '../requests/requests-view';
import { waybillsHref } from '../waybills/waybills-view';
import { StockList } from './stock-list';

interface OverviewProps {
  overview: AdminOverview;
  /** Customers' requests nobody has taken; `null` when they could not be counted. */
  requests: number | null;
}

/** Today's sales (administrators), the work waiting, the problems, and what is running out. */
export function Overview({ overview, requests }: OverviewProps) {
  const t = useTranslations('Overview');
  const locale = useLocale();
  const { orders, waybills, problems, stock, today } = overview;
  const work = [
    { key: 'paid', count: orders.paid, href: ordersHref({ view: 'action', status: 'paid' }) },
    {
      key: 'confirmed',
      count: orders.confirmed,
      href: ordersHref({ view: 'action', status: 'confirmed' }),
    },
    { key: 'noWaybill', count: waybills.none, href: waybillsHref({ view: 'none' }) },
    { key: 'ready', count: waybills.ready, href: waybillsHref({ view: 'ready' }) },
    { key: 'requests', count: requests ?? '–', href: requestsHref({ state: 'open' }) },
  ] as const;
  const trouble = [
    {
      key: 'waybill' as const,
      count: waybills.attention,
      href: waybillsHref({ view: 'attention' }),
    },
    ...ORDER_PROBLEM_FILTERS.map((problem) => ({
      key: problem,
      count: problems[problem],
      href: ordersHref({ view: 'all', problem }),
    })),
  ].filter(({ count }) => count > 0);
  return (
    <>
      {today !== null && (
        <Section id="today" title={t('today.title')}>
          <p className="text-3xl font-semibold tabular-nums">{formatMoney(today.amount, locale)}</p>
          <p className="text-sm text-muted-foreground">
            {t('today.orders', { count: today.orders })}
          </p>
        </Section>
      )}
      <Section id="work" title={t('work.title')}>
        <ul className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          {work.map(({ key, count, href }) => (
            <li key={key}>
              <Link
                href={href}
                className="flex h-full flex-col gap-1 rounded-lg border p-4 hover:bg-secondary"
              >
                <span className="text-3xl font-semibold tabular-nums">{count}</span>
                <span className="text-sm">{t(`work.${key}`)}</span>
              </Link>
            </li>
          ))}
        </ul>
      </Section>
      <Section id="problems" title={t('problems.title')}>
        {trouble.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('problems.none')}</p>
        ) : (
          <>
            <Link href={attentionHref()} className="text-sm underline underline-offset-4">
              {t('problems.all')}
            </Link>
            <ul className="flex flex-col divide-y border-y">
              {trouble.map(({ key, count, href }) => (
                <li key={key}>
                  <Link
                    href={href}
                    className="flex items-start gap-4 px-2 py-3 text-sm hover:bg-secondary"
                  >
                    <span className="min-w-8 text-xl leading-6 font-semibold text-destructive tabular-nums">
                      {count}
                    </span>
                    <span className="flex flex-col">
                      <span className="font-medium">{t(`problems.${key}.title`)}</span>
                      <span className="text-muted-foreground">{t(`problems.${key}.about`)}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </>
        )}
      </Section>
      <Section id="stock" title={t('stock.title')}>
        {stock.low.count + stock.soldOut.count === 0 ? (
          <p className="text-sm text-muted-foreground">{t('stock.none')}</p>
        ) : (
          <div className="grid items-start gap-6 lg:grid-cols-2">
            <StockList name="low" stock={stock.low} />
            <StockList name="soldOut" stock={stock.soldOut} />
          </div>
        )}
      </Section>
    </>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h2 id={id} className="text-lg font-semibold">
        {title}
      </h2>
      {children}
    </section>
  );
}
