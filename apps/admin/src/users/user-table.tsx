import type { AdminUser } from '@shop/contracts';
import { Badge } from '@shop/ui';
import { useTranslations } from 'next-intl';

import { useOrderTime } from '../orders/use-order-time';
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
            <tr key={user.id} className="align-top">
              <th scope="row" className="py-3 pr-4 font-normal">
                <Person user={user} />
              </th>
              {staff && <td className="py-3 pr-4">{tShell(`roles.${user.role}`)}</td>}
              <td className="py-3 pr-4">
                <State of="email" on={user.emailVerified} />
              </td>
              {staff && (
                <td className="py-3 pr-4">
                  <State of="secondFactor" on={user.secondFactor} />
                </td>
              )}
              <td className="py-3 pr-4 whitespace-nowrap">{time(user.createdAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <ul className="flex flex-col divide-y border-y lg:hidden">
        {users.map((user) => (
          <li key={user.id} className="flex flex-col gap-2 py-3 text-sm">
            <Person user={user} />
            <div className="flex flex-wrap items-center gap-2">
              {staff && <span>{tShell(`roles.${user.role}`)}</span>}
              <State of="email" on={user.emailVerified} named />
              {staff && <State of="secondFactor" on={user.secondFactor} named />}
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
      <div className="font-medium break-words">
        {user.lastName} {user.firstName}
      </div>
      <div className="break-all text-muted-foreground">{user.email}</div>
    </>
  );
}

interface StateProps {
  of: 'email' | 'secondFactor';
  on: boolean;
  /** Says what it is about, where no column heading does. */
  named?: boolean;
}

/** Filled when something is missing, so it stands out in a list. */
function State({ of, on, named = false }: StateProps) {
  const t = useTranslations('Users');
  return (
    <Badge variant={on ? 'outline' : 'secondary'}>
      {t(`${named ? (`${of}Named` as const) : of}.${on ? 'on' : 'off'}`)}
    </Badge>
  );
}
