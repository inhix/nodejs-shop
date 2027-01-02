import type { SupportRequestList } from '@shop/contracts';
import type { Loaded } from '@shop/next-session/api-result';
import { Alert, AlertDescription } from '@shop/ui';
import { useTranslations } from 'next-intl';

import { ListPages } from '../staff/list-pages';
import { RequestList } from './request-list';
import { requestsHref } from './requests-view';
import type { RequestsView } from './requests-view';

interface RequestResultsProps {
  view: RequestsView;
  loaded: Loaded<SupportRequestList>;
}

/** The page of requests with its paging, or why there is none. */
export function RequestResults({ view, loaded }: RequestResultsProps) {
  const t = useTranslations('Requests');
  if (!loaded.ok) {
    return (
      <Alert variant="destructive">
        <AlertDescription>{t('unavailable')}</AlertDescription>
      </Alert>
    );
  }
  const { items, nextCursor } = loaded.data;
  const { state, cursor } = view;
  return (
    <>
      {items.length === 0 ? (
        <p className="py-8 text-muted-foreground">
          {t(cursor === undefined ? `empty.${state}` : 'noMore')}
        </p>
      ) : (
        <RequestList requests={items} />
      )}
      <ListPages
        first={cursor === undefined ? undefined : requestsHref({ state })}
        next={nextCursor === null ? undefined : requestsHref({ state, cursor: nextCursor })}
      />
    </>
  );
}
