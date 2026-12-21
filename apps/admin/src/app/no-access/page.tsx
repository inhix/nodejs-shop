import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { SignOutButton } from '../../staff/sign-out-button';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('NoAccess');
  return { title: t('title') };
}

/**
 * For a signed-in customer (#324). Sign-in already ended a customer's new session; a customer
 * session that reaches the staff pages otherwise (a role taken away) is ended by signing out
 * here. The API refuses customers on every admin route anyway (403 `forbidden`).
 */
export default async function NoAccessPage() {
  const t = await getTranslations('NoAccess');
  return (
    <main className="mx-auto flex w-full max-w-md flex-col items-start gap-4 px-4 py-16">
      <h1 className="text-3xl font-semibold">{t('title')}</h1>
      <p>{t('description')}</p>
      <SignOutButton />
    </main>
  );
}
