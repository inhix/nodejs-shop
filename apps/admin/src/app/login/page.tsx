import { Alert, AlertDescription } from '@shop/ui';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { LoginForm } from '../../staff/login-form';
import { staffNextPath } from '../../staff/sign-in-state';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('Login');
  return { title: t('title') };
}

/**
 * Staff sign-in. Rendered per request: it reads `?next=` (a path on this site, from the proxy)
 * and `?expired=1`, set when a session ended (ADR 0012's staff limits). Never a redirect for a
 * visitor who still has a cookie: one the API no longer accepts would bounce between pages.
 */
export default async function LoginPage({ searchParams }: PageProps<'/login'>) {
  const t = await getTranslations();
  const query = await searchParams;
  const next = staffNextPath(query.next);
  return (
    <main className="mx-auto flex w-full max-w-sm flex-col gap-6 px-4 py-16">
      <div className="flex flex-col gap-1">
        <p className="text-sm text-muted-foreground">{t('App.name')}</p>
        <h1 className="text-3xl font-semibold">{t('Login.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('Login.intro')}</p>
      </div>
      {query.expired === '1' && (
        <Alert role="status">
          <AlertDescription>{t('Login.sessionEnded')}</AlertDescription>
        </Alert>
      )}
      <LoginForm next={next} />
    </main>
  );
}
