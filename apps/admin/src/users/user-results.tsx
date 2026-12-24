import type { AdminUserList } from '@shop/contracts';
import type { Loaded } from '@shop/next-session/api-result';
import { Alert, AlertDescription } from '@shop/ui';
import { useTranslations } from 'next-intl';

import { ListPages } from '../staff/list-pages';
import { usersHref } from './list-query';
import type { UsersView } from './list-query';
import { UserTable } from './user-table';

interface UserResultsProps {
  view: UsersView;
  loaded: Loaded<AdminUserList>;
}

/** The page of users with its paging, or why there is none. */
export function UserResults({ view, loaded }: UserResultsProps) {
  const t = useTranslations('Users');
  if (!loaded.ok) {
    return (
      <Alert variant="destructive">
        <AlertDescription>{t('unavailable')}</AlertDescription>
      </Alert>
    );
  }
  const { items, nextCursor } = loaded.data;
  const { cursor, ...firstPage } = view;
  const empty = view.q === undefined ? 'empty' : (`notFound.${view.view}` as const);
  return (
    <>
      {items.length === 0 ? (
        <p className="py-8 text-muted-foreground">{t(cursor === undefined ? empty : 'noMore')}</p>
      ) : (
        <UserTable users={items} view={view.view} />
      )}
      <ListPages
        first={cursor === undefined ? undefined : usersHref(firstPage)}
        next={nextCursor === null ? undefined : usersHref({ ...view, cursor: nextCursor })}
      />
    </>
  );
}
