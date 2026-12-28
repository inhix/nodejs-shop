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

/**
 * The staff pages' frame: header with who is signed in and sign-out, sidebar, content. From 768 px
 * the header and the sidebar stay on the screen (#735); what sticks below them starts at `top-14`,
 * the header's height, so the header keeps to one row and a long name is cut short. On phones they
 * scroll away: there the room is needed for the page.
 */
export async function StaffShell({ user, children }: StaffShellProps) {
  const t = await getTranslations();
  return (
    <div className="flex min-h-screen flex-col">
      <header className="border-b bg-background md:sticky md:top-0 md:z-30 print:static">
        <div className="flex min-h-14 flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2 md:h-14 md:flex-nowrap">
          <span className="shrink-0 text-lg font-semibold">{t('App.name')}</span>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm md:min-w-0 md:flex-nowrap">
            <span className="md:truncate">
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
        <aside className="border-b p-3 md:w-56 md:shrink-0 md:border-r md:border-b-0 md:p-0">
          <div className="md:sticky md:top-14 md:max-h-[calc(100dvh-3.5rem)] md:overflow-y-auto md:p-3">
            <StaffNav role={user.role} />
          </div>
        </aside>
        <main className="w-full max-w-6xl min-w-0 flex-1 px-4 pt-8 pb-20 md:px-8">{children}</main>
      </div>
      <Suspense fallback={null}>
        <Assistant role={user.role} />
      </Suspense>
    </div>
  );
}
