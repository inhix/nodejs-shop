import type { SalesReport as Report } from '@shop/contracts';
import { formatMoney } from '@shop/ui';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';

import { useProductWords } from '../products/use-product-words';
import { WHOLE_ROW } from '../staff/whole-row';
import { dayName } from './day-name';
import { SalesChart } from './sales-chart';

/** A period's sales: the total, the days as bars and as a table, and the best sellers. */
export function SalesReport({ report }: { report: Report }) {
  const t = useTranslations('Reports');
  const locale = useLocale();
  const { total, days, products } = report;
  if (total.orders === 0) return <p className="py-8 text-muted-foreground">{t('empty')}</p>;
  return (
    <>
      <section aria-labelledby="by-day" className="flex flex-col gap-4">
        <h2 id="by-day" className="text-lg font-semibold">
          {t('byDay')}
        </h2>
        <div>
          <p className="text-3xl font-semibold tabular-nums">{formatMoney(total.amount, locale)}</p>
          <p className="text-sm text-muted-foreground">{t('orders', { count: total.orders })}</p>
        </div>
        <SalesChart days={days} />
        <details className="text-sm">
          <summary className="w-fit cursor-pointer underline underline-offset-4">
            {t('table')}
          </summary>
          <table className="mt-3 w-full max-w-md">
            <thead>
              <tr className="border-b border-foreground text-muted-foreground">
                <th scope="col" className="py-2 text-left font-normal">
                  {t('columns.day')}
                </th>
                <th scope="col" className="py-2 text-right font-normal">
                  {t('columns.orders')}
                </th>
                <th scope="col" className="py-2 text-right font-normal">
                  {t('columns.amount')}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y tabular-nums">
              {[...days].reverse().map((day) => (
                <tr key={day.day}>
                  <th scope="row" className="py-2 text-left font-normal">
                    {dayName(day.day, locale)}
                  </th>
                  <td className="py-2 text-right">{day.orders}</td>
                  <td className="py-2 text-right">{formatMoney(day.amount, locale)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      </section>
      <BestSellers products={products} />
      <p className="text-sm text-muted-foreground">{t('meaning')}</p>
    </>
  );
}

function BestSellers({ products }: { products: Report['products'] }) {
  const t = useTranslations('Reports');
  const locale = useLocale();
  const { amount } = useProductWords();
  if (products.length === 0) return null;
  return (
    <section aria-labelledby="best" className="flex flex-col gap-3">
      <h2 id="best" className="text-lg font-semibold">
        {t('best')}
      </h2>
      <p className="text-sm text-muted-foreground">{t('bestAbout')}</p>
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-foreground text-muted-foreground">
            <th scope="col" className="py-2 text-left font-normal">
              {t('columns.product')}
            </th>
            <th scope="col" className="py-2 pl-4 text-right font-normal">
              {t('columns.quantity')}
            </th>
            <th scope="col" className="py-2 pl-4 text-right font-normal">
              {t('columns.amount')}
            </th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {products.map(({ productId, name, measure, quantity, amount: money }, index) => (
            <tr key={index} className={productId === null ? undefined : WHOLE_ROW.row}>
              <th scope="row" className="py-2 text-left font-medium break-words">
                {productId === null ? (
                  <>
                    {name} <span className="text-muted-foreground">{t('deleted')}</span>
                  </>
                ) : (
                  <Link href={`/products/${productId}`} className={WHOLE_ROW.link}>
                    {name}
                  </Link>
                )}
              </th>
              <td className="py-2 pl-4 text-right whitespace-nowrap tabular-nums">
                {amount(measure, quantity)}
              </td>
              <td className="py-2 pl-4 text-right whitespace-nowrap tabular-nums">
                {formatMoney(money, locale)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
