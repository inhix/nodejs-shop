import type { SupportRequestSummary } from '@shop/contracts';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { useOrderTime } from '../orders/use-order-time';
import { WHOLE_ROW } from '../staff/whole-row';
import { RequestStatus } from './request-status';

/** Requests as rows that open them. */
export function RequestList({ requests }: { requests: readonly SupportRequestSummary[] }) {
  const t = useTranslations('Requests');
  const time = useOrderTime();
  return (
    <ul className="flex flex-col divide-y border-y">
      {requests.map((request) => (
        <li key={request.id} className={`flex flex-col gap-1 px-2 py-3 text-sm ${WHOLE_ROW.row}`}>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Link
              href={`/requests/${request.id}`}
              className={`font-medium break-words underline underline-offset-4 ${WHOLE_ROW.link}`}
            >
              {request.name}
            </Link>
            <RequestStatus request={request} />
            <time dateTime={request.createdAt} className="text-muted-foreground">
              {time(request.createdAt)}
            </time>
          </div>
          {request.orderNumber !== null && (
            <p>{t('order', { number: String(request.orderNumber) })}</p>
          )}
          <p className="line-clamp-2 break-words text-muted-foreground">{request.excerpt}</p>
        </li>
      ))}
    </ul>
  );
}
