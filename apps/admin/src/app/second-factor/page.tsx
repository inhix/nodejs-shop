import { Alert, AlertDescription } from '@shop/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { CodeForm } from '../../second-factor/code-form';
import { checkStaff } from '../../staff/current-staff';
import { SignOutButton } from '../../staff/sign-out-button';
import { secondFactorPath, secondFactorSetUpPath, staffNextPath } from '../../staff/sign-in-state';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('SecondFactor.enter');
  return { title: t('title') };
}

/**
 * The step between the password and the staff pages for an account with a second factor (ADR
 * 0037). `?recovery=1` asks for a recovery code instead, as a link, so it needs no JavaScript.
 * Anyone who has nothing to enter is sent on.
 */
export default async function SecondFactorPage({ searchParams }: PageProps<'/second-factor'>) {
  const query = await searchParams;
  const next = staffNextPath(query.next);
  const check = await checkStaff();
  if (check.kind === 'signed-out') redirect('/login?expired=1');
  if (check.kind === 'not-staff') redirect('/no-access');
  if (check.kind === 'staff' && check.user.secondFactor === 'setup_required') {
    redirect(secondFactorSetUpPath(next));
  }
  if (check.kind === 'staff' && check.user.secondFactor !== 'required') redirect(next ?? '/');
  const t = await getTranslations();
  const kind = query.recovery === '1' ? 'recovery' : 'app';
  return (
    <main className="mx-auto flex w-full max-w-sm flex-col gap-6 px-4 py-16">
      <div className="flex flex-col gap-1">
        <p className="text-sm text-muted-foreground">{t('App.name')}</p>
        <h1 className="text-3xl font-semibold">{t('SecondFactor.enter.title')}</h1>
      </div>
      {check.kind === 'unavailable' ? (
        <Alert variant="destructive">
          <AlertDescription>{t('Shell.unavailable')}</AlertDescription>
        </Alert>
      ) : (
        <>
          {/* A new form per kind: a code typed or refused in one says nothing about the other. */}
          <CodeForm key={kind} next={next} kind={kind} />
          <Link
            href={secondFactorPath(next, { recovery: kind === 'app' })}
            className="text-sm underline underline-offset-4"
          >
            {t(`SecondFactor.enter.${kind}.other`)}
          </Link>
          <p className="text-sm text-muted-foreground">{t('SecondFactor.enter.help')}</p>
        </>
      )}
      <SignOutButton />
    </main>
  );
}
