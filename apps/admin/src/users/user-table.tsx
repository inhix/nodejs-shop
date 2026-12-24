import type { AdminUser } from '@shop/contracts';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { useOrderTime } from '../orders/use-order-time';
import { WHOLE_ROW } from '../staff/whole-row';
import { AccountState } from './account-state';
import type { UsersView } from './list-query';

/** A customer has no role to tell apart and no second factor. */
const HEADINGS = {
  staff: ['person', 'role', 'email', 'secondFactor', 'since'],
  customers: ['person', 'email', 'since'],
} as const;

interface UserTableProps {
  users: readonly AdminUser[];
  view: UsersView['view'];
}

/** The users as a table, or as cards where a table does not fit (a phone). */
export function UserTable({ users, view }: UserTableProps) {
  const t = useTranslations('Users');
  const tShell = useTranslations('Shell');
  const time = useOrderTime();
  const staff = view === 'staff';
  return (
    <>
      <table className="hidden w-full text-left text-sm lg:table">
        <caption className="sr-only">{t(`views.${view}`)}</caption>
        <thead className="border-b border-foreground text-muted-foreground">
          <tr>
            {HEADINGS[view].map((heading) => (
              <th key={heading} scope="col" className="py-2 pr-4 font-medium">
                {t(`columns.${heading}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y">
          {users.map((user) => (
            <tr key={user.id} className={`align-top ${WHOLE_ROW.row}`}>
              <th scope="row" className="py-3 pr-4 font-normal">
                <Person user={user} />
              </th>
              {staff && <td className="py-3 pr-4">{tShell(`roles.${user.role}`)}</td>}
              <td className="py-3 pr-4">
                <AccountState of="email" on={user.emailVerified} />
              </td>
              {staff && (
                <td className="py-3 pr-4">
                  <AccountState of="secondFactor" on={user.secondFactor} />
                </td>
              )}
              <td className="py-3 pr-4 whitespace-nowrap">{time(user.createdAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <ul className="flex flex-col divide-y border-y lg:hidden">
        {users.map((user) => (
          <li key={user.id} className={`flex flex-col gap-2 py-3 text-sm ${WHOLE_ROW.row}`}>
            <Person user={user} />
            <div className="flex flex-wrap items-center gap-2">
              {staff && <span>{tShell(`roles.${user.role}`)}</span>}
              <AccountState of="email" on={user.emailVerified} named />
              {staff && <AccountState of="secondFactor" on={user.secondFactor} named />}
            </div>
            <div className="text-muted-foreground">
              {t('sinceOn', { time: time(user.createdAt) })}
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

function Person({ user }: { user: AdminUser }) {
  return (
    <>
      <Link
        href={`/users/${user.id}`}
        className={`font-medium break-words text-primary hover:underline ${WHOLE_ROW.link}`}
      >
        {user.lastName} {user.firstName}
      </Link>
      <div className="break-all text-muted-foreground">{user.email}</div>
    </>
  );
}
