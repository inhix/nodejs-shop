import { DEFAULT_LOCALE, storeInfoLineSchema } from '@shop/contracts';
import type { Locale } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { getTranslations } from 'next-intl/server';

import { Link } from '../i18n/navigation';
import { getPublicApiClient } from '../public-api-client';

/**
 * One line above the header, from the admin (#735). It scrolls away with the page; the header
 * below it stays. Nothing when it is off or the API cannot say: no page depends on it.
 */
export async function InfoLine({ locale }: { locale: Locale }) {
  const [t, loaded] = await Promise.all([
    getTranslations({ locale, namespace: 'Header' }),
    load(storeInfoLineSchema, () => getPublicApiClient().GET('/store/info-line')),
  ]);
  const line = loaded.ok ? loaded.data.line : null;
  if (line === null) return null;
  const translated = line.text[locale];
  const text = translated ?? line.text[DEFAULT_LOCALE];
  return (
    <aside
      aria-label={t('info')}
      lang={translated === undefined ? DEFAULT_LOCALE : undefined}
      className="bg-foreground px-4 py-2 text-center text-sm text-balance wrap-anywhere text-background print:hidden"
    >
      {line.link === null ? (
        text
      ) : (
        <Link href={line.link} className="underline underline-offset-4">
          {text}
        </Link>
      )}
    </aside>
  );
}
