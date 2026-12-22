import type { ReactNode } from 'react';

import { AccountNav } from '../../../account/account-nav';

/** The account's pages (#336, decision 1): the menu beside them, above them on phones. */
export default function AccountLayout({ children }: { children: ReactNode }) {
  return (
    <div className="grid gap-6 md:grid-cols-[12rem_1fr] md:gap-10">
      <AccountNav />
      <div className="min-w-0">{children}</div>
    </div>
  );
}
