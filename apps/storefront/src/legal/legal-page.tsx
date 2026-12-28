import { DEFAULT_LOCALE } from '@shop/contracts';
import type { Locale } from '@shop/contracts';
import { Alert, AlertDescription } from '@shop/ui';
import { RichText } from '@shop/ui/rich-text';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { analyticsOn } from '../analytics/umami';
import { siteLocale } from '../i18n/site-locale';
import { publicPageMetadata } from '../seo/site-metadata';
import { getEditedPage } from './edited-page';
import { loadLegalText } from './load-legal';
import { forAnalytics, renderLegalText } from './legal-text';
import type { LegalPage as Page } from './legal-text';
import { sellerDetails } from './seller';

export function legalLocale(locale: string): Locale {
  return siteLocale(locale);
}

/** A legal page's title and addresses (#340). */
export async function legalMetadata(page: Page, locale: Locale): Promise<Metadata> {
  const t = await getTranslations({ locale, namespace: 'Legal' });
  const loaded = await getEditedPage(page, locale);
  const edited = loaded.ok ? loaded.data.page : null;
  return {
    title: edited?.text.title ?? t(`titles.${page}`),
    ...(await publicPageMetadata(
      `/${page}`,
      locale,
      edited === null ? {} : { languages: edited.languages },
    )),
  };
}

const TEXT_CLASS =
  'legal-text flex flex-col gap-3 [&_a]:underline [&_a]:underline-offset-4 [&_h1]:text-[2.75rem] [&_h1]:leading-tight max-md:[&_h1]:text-[2rem] [&_h1]:font-semibold [&_h2]:mt-4 [&_h2]:text-xl [&_h2]:font-semibold [&_li]:ml-6 [&_ol]:list-decimal [&_ul]:list-disc';

/**
 * A legal or info page (#340) with the seller's details filled in: as an administrator saved it
 * (#734), else its Markdown file. The Ukrainian text is the binding one; a page in another language
 * says so first (decision 4).
 */
export async function LegalPage({ page, locale }: { page: Page; locale: Locale }) {
  const t = await getTranslations({ locale, namespace: 'Legal' });
  const [loaded, seller] = await Promise.all([getEditedPage(page, locale), sellerDetails(locale)]);
  if (!loaded.ok) {
    return (
      <div className="flex max-w-3xl flex-col gap-4">
        <h1 className="text-[2.75rem] leading-tight font-semibold max-md:text-[2rem]">
          {t(`titles.${page}`)}
        </h1>
        <Alert variant="destructive">
          <AlertDescription>{t('unavailable')}</AlertDescription>
        </Alert>
      </div>
    );
  }
  const edited = loaded.data.page;
  if (edited !== null) {
    const { language, text } = edited;
    return (
      <article className="flex max-w-3xl flex-col gap-4">
        {language !== DEFAULT_LOCALE && <Prevails text={t('ukrainianPrevails')} />}
        <div lang={language} className="flex flex-col gap-3">
          <h1 className="text-[2.75rem] leading-tight font-semibold wrap-anywhere max-md:text-[2rem]">
            {text.title}
          </h1>
          <RichText
            text={text.text}
            heading={2}
            // These pages have no images (ADR 0053).
            imagesUrl=""
            details={{ values: { ...seller }, missing: t('missing') }}
            className="[&_h2]:text-xl [&_h3]:text-lg"
          />
        </div>
      </article>
    );
  }
  const text = forAnalytics(await loadLegalText(page, locale), analyticsOn());
  return (
    <article className="flex max-w-3xl flex-col gap-4">
      {locale !== DEFAULT_LOCALE && <Prevails text={t('ukrainianPrevails')} />}
      <div
        className={TEXT_CLASS}
        // Our own Markdown, rendered on the server; the seller's details in it are escaped.
        dangerouslySetInnerHTML={{ __html: renderLegalText(text, seller, t('missing')) }}
      />
    </article>
  );
}

function Prevails({ text }: { text: string }) {
  return <p className="bg-muted p-4 text-sm">{text}</p>;
}
