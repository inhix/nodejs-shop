import type { CurrentUser } from '@shop/contracts';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';

import { SignOutButton } from './sign-out-button';
import { StaffNav } from './staff-nav';

interface StaffShellProps {
  user: CurrentUser;
  children: ReactNode;
}

/** The staff pages' frame: header with who is signed in and sign-out, sidebar, content. */
export async function StaffShell({ user, children }: StaffShellProps) {
  const t = await getTranslations();
  return (
    <div className="flex min-h-screen flex-col">
      <header className="border-b">
        <div className="flex h-14 items-center justify-between gap-4 px-4">
          <span className="text-lg font-semibold">{t('App.name')}</span>
          <div className="flex items-center gap-3 text-sm">
            <span>
              <span className="font-medium">
                {user.firstName} {user.lastName}
              </span>
              <span className="text-muted-foreground"> · {t(`Shell.roles.${user.role}`)}</span>
            </span>
            <SignOutButton />
          </div>
        </div>
      </header>
      <div className="flex flex-1 flex-col md:flex-row">
        <aside className="border-b p-3 md:w-56 md:shrink-0 md:border-r md:border-b-0">
          <StaffNav />
        </aside>
        <main className="w-full max-w-6xl flex-1 px-4 py-8 md:px-8">{children}</main>
      </div>
    </div>
  );
}
