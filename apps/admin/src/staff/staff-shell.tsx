import type { CurrentUser } from '@shop/contracts';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import type { ReactNode } from 'react';

import { LanguageButton } from '../i18n/language-button';
import { Assistant } from '../assistant/assistant';
import { SignOutButton } from './sign-out-button';
import { StaffMenu } from './staff-menu';
import { StaffNav } from './staff-nav';

interface StaffShellProps {
  user: CurrentUser;
  children: ReactNode;
}

/**
 * The staff pages' frame: header with who is signed in and sign-out, sidebar, content. The header
 * and the sidebar stay on the screen (#735); what sticks below them starts at `top-14`, the
 * header's height, so the header keeps to one row and a long name is cut short. Below 768 px the
 * sections and the account are in a menu, and the helper's button is at the header's right end.
 */
export async function StaffShell({ user, children }: StaffShellProps) {
  const t = await getTranslations();
  const account = (
    <>
      <span className="font-medium">
        {user.firstName} {user.lastName}
      </span>
      <span className="text-muted-foreground"> · {t(`Shell.roles.${user.role}`)}</span>
    </>
  );
  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-30 border-b bg-background print:static">
        <div className="flex h-14 items-center gap-x-1 px-2 md:justify-between md:gap-x-4 md:px-4">
          <StaffMenu
            role={user.role}
            account={account}
            language={<LanguageButton />}
            signOut={<SignOutButton />}
          />
          <span className="shrink-0 text-lg font-semibold">{t('App.name')}</span>
          <div className="flex min-w-0 items-center gap-x-3 text-sm max-md:hidden">
            <span className="truncate">{account}</span>
            <Link href="/security" className="underline underline-offset-4">
              {t('Shell.security')}
            </Link>
            <LanguageButton />
            <SignOutButton />
          </div>
        </div>
      </header>
      <div className="flex flex-1 flex-col md:flex-row">
        <aside className="w-56 shrink-0 border-r max-md:hidden">
          <div className="sticky top-14 max-h-[calc(100dvh-3.5rem)] overflow-y-auto p-3">
            <StaffNav role={user.role} />
          </div>
        </aside>
        <main className="w-full max-w-6xl min-w-0 flex-1 px-4 pt-6 pb-20 md:px-8 md:pt-8">
          {children}
        </main>
      </div>
      <Suspense fallback={null}>
        <Assistant role={user.role} />
      </Suspense>
    </div>
  );
}
