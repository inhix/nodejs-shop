import { DEFAULT_LOCALE } from '@shop/contracts';
import type { ShopLocale as Locale } from '@shop/contracts';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { analyticsOn } from '../analytics/umami';
import { publicPageMetadata } from '../seo/site-metadata';
import { loadLegalText } from './load-legal';
import { forAnalytics, renderLegalText } from './legal-text';
import type { LegalPage as Page } from './legal-text';
import { sellerDetails } from './seller';
import { siteLocale } from '../i18n/site-locale';

export function legalLocale(locale: string): Locale {
  return siteLocale(locale);
}

/** A legal page's title and addresses (#340). */
export async function legalMetadata(page: Page, locale: Locale): Promise<Metadata> {
  const t = await getTranslations({ locale, namespace: 'Legal' });
  return { title: t(`titles.${page}`), ...(await publicPageMetadata(`/${page}`, locale)) };
}

/**
 * A legal or info page (#340): its Markdown text with the seller's details filled in. The
 * Ukrainian text is the binding one; a page in another language says so first (decision 4).
 */
export async function LegalPage({ page, locale }: { page: Page; locale: Locale }) {
  const t = await getTranslations({ locale, namespace: 'Legal' });
  const text = forAnalytics(await loadLegalText(page, locale), analyticsOn());
  const html = renderLegalText(text, sellerDetails(), t('missing'));
  return (
    <article className="flex max-w-3xl flex-col gap-4">
      {locale !== DEFAULT_LOCALE && (
        <p className="bg-muted p-4 text-sm">{t('ukrainianPrevails')}</p>
      )}
      <div
        className="legal-text flex flex-col gap-3 [&_a]:underline [&_a]:underline-offset-4 [&_h1]:text-[2.75rem] [&_h1]:leading-tight max-md:[&_h1]:text-[2rem] [&_h1]:font-semibold [&_h2]:mt-4 [&_h2]:text-xl [&_h2]:font-semibold [&_li]:ml-6 [&_ol]:list-decimal [&_ul]:list-disc"
        // Our own Markdown, rendered on the server; the seller's details in it are escaped.
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </article>
  );
}
