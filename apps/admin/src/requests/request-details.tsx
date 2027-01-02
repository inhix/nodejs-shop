import type { SupportRequest } from '@shop/contracts';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { ordersHref } from '../orders/list-query';
import { useOrderTime } from '../orders/use-order-time';

/** What the customer wrote, and how to answer. */
export function RequestDetails({ request }: { request: SupportRequest }) {
  const t = useTranslations('Request');
  const time = useOrderTime();
  const { email, orderNumber, locale, message, createdAt, doneAt } = request;
  const number = orderNumber === null ? null : String(orderNumber);
  return (
    <div className="flex flex-col gap-4">
      <p lang={locale} className="border-l-2 pl-4 break-words whitespace-pre-wrap">
        {message}
      </p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
        <dt className="text-muted-foreground">{t('email')}</dt>
        <dd className="break-all">
          <a href={`mailto:${encodeURIComponent(email)}`} className="underline underline-offset-4">
            {email}
          </a>
        </dd>
        {number !== null && (
          <>
            <dt className="text-muted-foreground">{t('order')}</dt>
            <dd>
              <Link
                href={ordersHref({ view: 'all', q: number })}
                className="underline underline-offset-4"
              >
                №{number}
              </Link>{' '}
              {t('typed')}
            </dd>
          </>
        )}
        <dt className="text-muted-foreground">{t('language')}</dt>
        <dd>{t(`languages.${locale}`)}</dd>
        <dt className="text-muted-foreground">{t('sent')}</dt>
        <dd>{time(createdAt)}</dd>
        {doneAt !== null && (
          <>
            <dt className="text-muted-foreground">{t('done')}</dt>
            <dd>{time(doneAt)}</dd>
          </>
        )}
      </dl>
      <p className="text-sm text-muted-foreground">{t('hint')}</p>
    </div>
  );
}
