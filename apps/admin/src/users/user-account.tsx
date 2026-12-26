import type { AdminUser } from '@shop/contracts';
import { useTranslations } from 'next-intl';

import { useOrderTime } from '../orders/use-order-time';
import { AccountState } from './account-state';

/** The account's facts, under the person's name. */
export function UserAccount({ user }: { user: AdminUser }) {
  const t = useTranslations('Users');
  const tShell = useTranslations('Shell');
  const time = useOrderTime();
  if (user.deletedAt !== null) {
    return (
      <p className="text-sm text-muted-foreground">
        {t('deletedOn', { time: time(user.deletedAt) })}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2 text-sm">
      <a
        href={`mailto:${user.email}`}
        className="self-start break-all text-muted-foreground underline underline-offset-4 hover:text-foreground"
      >
        {user.email}
      </a>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{tShell(`roles.${user.role}`)}</span>
        <AccountState of="email" on={user.emailVerified} named />
        {user.role !== 'customer' && (
          <AccountState of="secondFactor" on={user.secondFactor} named />
        )}
      </div>
      <p className="text-muted-foreground">{t('sinceOn', { time: time(user.createdAt) })}</p>
    </div>
  );
}
