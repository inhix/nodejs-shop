import type { CurrentUser } from '@shop/contracts';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import type { ReactNode } from 'react';

import { Assistant } from '../assistant/assistant';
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
        <div className="flex min-h-14 flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2">
          <span className="text-lg font-semibold">{t('App.name')}</span>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <span>
              <span className="font-medium">
                {user.firstName} {user.lastName}
              </span>
              <span className="text-muted-foreground"> · {t(`Shell.roles.${user.role}`)}</span>
            </span>
            <Link href="/security" className="underline underline-offset-4">
              {t('Shell.security')}
            </Link>
            <SignOutButton />
          </div>
        </div>
      </header>
      <div className="flex flex-1 flex-col md:flex-row">
        <aside className="border-b p-3 md:w-56 md:shrink-0 md:border-r md:border-b-0">
          <StaffNav role={user.role} />
        </aside>
        <main className="w-full max-w-6xl min-w-0 flex-1 px-4 pt-8 pb-20 md:px-8">{children}</main>
      </div>
      <Suspense fallback={null}>
        <Assistant role={user.role} />
      </Suspense>
    </div>
  );
}
