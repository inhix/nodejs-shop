import { Alert, AlertDescription } from '@shop/ui';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { SecondFactorSettings } from '../../../second-factor/second-factor-settings';
import { checkStaff } from '../../../staff/current-staff';
import { secondFactorPath, staffNextPath } from '../../../staff/sign-in-state';
import { SignOutButton } from '../../../staff/sign-out-button';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('SecondFactor.setUp');
  return { title: t('title') };
}

/**
 * Where staff without a second factor set theirs up before anything else (ADR 0037). Outside the
 * staff layout, which sends them here. Once it is on this page does not redirect: confirming
 * refreshes it while the recovery codes are on the screen, and they are shown only once.
 */
export default async function SetUpPage({ searchParams }: PageProps<'/second-factor/set-up'>) {
  const next = staffNextPath((await searchParams).next);
  const check = await checkStaff();
  if (check.kind === 'signed-out') redirect('/login?expired=1');
  if (check.kind === 'not-staff') redirect('/no-access');
  if (check.kind === 'staff' && check.user.secondFactor === 'required') {
    redirect(secondFactorPath(next));
  }
  const t = await getTranslations();
  return (
    <main className="mx-auto flex w-full max-w-lg flex-col gap-6 px-4 py-16">
      <div className="flex flex-col gap-1">
        <p className="text-sm text-muted-foreground">{t('App.name')}</p>
        <h1 className="text-3xl font-semibold">{t('SecondFactor.setUp.title')}</h1>
      </div>
      {check.kind === 'unavailable' ? (
        <Alert variant="destructive">
          <AlertDescription>{t('Shell.unavailable')}</AlertDescription>
        </Alert>
      ) : (
        <SecondFactorSettings
          setUp={{ done: check.user.secondFactor === 'verified', next: next ?? '/' }}
        />
      )}
      <SignOutButton />
    </main>
  );
}
