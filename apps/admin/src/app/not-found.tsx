import type { Metadata } from 'next';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('NotFound.page');
  return { title: t('title') };
}

/** An address the admin does not have. */
export default function NotFoundPage() {
  const t = useTranslations('NotFound.page');
  return (
    <main className="mx-auto flex w-full max-w-xl flex-col items-start gap-4 px-4 py-16">
      <h1 className="text-3xl font-semibold">{t('title')}</h1>
      <p>{t('description')}</p>
      <Link href="/" className="underline underline-offset-4">
        {t('home')}
      </Link>
    </main>
  );
}
