import type { AttentionItem, AttentionList } from '@shop/contracts';
import type { Loaded } from '@shop/next-session/api-result';
import { Alert, AlertDescription, formatMoney } from '@shop/ui';
import { useLocale, useTranslations } from 'next-intl';

import { OrderLink } from '../orders/order-link';
import { useOrderTime } from '../orders/use-order-time';
import { ListPages } from '../staff/list-pages';
import { WHOLE_ROW } from '../staff/whole-row';
import { attentionHref } from './attention-view';

interface AttentionResultsProps {
  /** The page's marker; undefined on the first page. */
  cursor: string | undefined;
  loaded: Loaded<AttentionList>;
}

/** What waits for a person, the longest waiting first, or why there is nothing to show. */
export function AttentionResults({ cursor, loaded }: AttentionResultsProps) {
  const t = useTranslations('Attention');
  if (!loaded.ok) {
    return (
      <Alert variant="destructive">
        <AlertDescription>{t('unavailable')}</AlertDescription>
      </Alert>
    );
  }
  const { items, nextCursor } = loaded.data;
  return (
    <>
      {items.length === 0 ? (
        <p className="py-8 text-muted-foreground">{t(cursor === undefined ? 'empty' : 'noMore')}</p>
      ) : (
        <ul className="flex flex-col divide-y border-y">
          {items.map((item) => (
            <AttentionRow key={item.id} item={item} />
          ))}
        </ul>
      )}
      <ListPages
        first={cursor === undefined ? undefined : attentionHref()}
        next={nextCursor === null ? undefined : attentionHref(nextCursor)}
      />
    </>
  );
}

function AttentionRow({ item: { kind, since, amount, order } }: { item: AttentionItem }) {
  const t = useTranslations('Attention');
  const locale = useLocale();
  const time = useOrderTime();
  return (
    <li className={`flex flex-col gap-1 px-2 py-3 text-sm ${WHOLE_ROW.row}`}>
      <div className="flex items-baseline justify-between gap-3">
        <span className="font-semibold">{t(`kinds.${kind}.title`)}</span>
        {amount !== null && (
          <span className="font-medium whitespace-nowrap tabular-nums">
            {formatMoney(amount, locale)}
          </span>
        )}
      </div>
      <p>{t(`kinds.${kind}.about`)}</p>
      <div className="text-muted-foreground">
        <OrderLink order={order} wholeRow /> · {order.customer.lastName} {order.customer.firstName}{' '}
        · {t('since', { time: time(since) })}
      </div>
    </li>
  );
}
