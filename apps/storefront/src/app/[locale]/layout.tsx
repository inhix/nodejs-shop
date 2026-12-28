import type { Metadata } from 'next';
import { hasLocale, NextIntlClientProvider } from 'next-intl';
import { notFound } from 'next/navigation';

import { analyticsOn } from '../../analytics/umami';
import { VisitCounter } from '../../analytics/visit-counter';
import { getContactLinks } from '../../contact/contact-links';
import { routing } from '../../i18n/routing';
import { shownLanguages } from '../../languages/shown-languages';
import { hasSales } from '../../seo/public-catalog';
import { sharedLink } from '../../seo/site-metadata';
import { shopPictures } from '../../shop-files/shop-files';
import { fontVariables } from '../../site/fonts';
import { InfoLine } from '../../site/info-line';
import { SiteFooter } from '../../site/site-footer';
import { SiteHeader } from '../../site/site-header';
import { shopName } from '../../site/shop-name';

import '../globals.css';

export function generateStaticParams() {
  return routing.locales.map((locale) => ({ locale }));
}

export async function generateMetadata({ params }: LayoutProps<'/[locale]'>): Promise<Metadata> {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) {
    return {};
  }
  const name = await shopName(locale);
  const { icon } = shopPictures();
  return {
    title: { default: name, template: `%s | ${name}` },
    openGraph: await sharedLink(locale),
    // A phone's home screen takes no SVG.
    ...(icon && {
      icons: { icon: icon.path, ...(icon.format === 'png' && { apple: icon.path }) },
    }),
  };
}

/** The root layout: every page is under `[locale]` (ADR 0025). */
export default async function LocaleLayout({ children, params }: LayoutProps<'/[locale]'>) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) {
    notFound();
  }
  const name = await shopName(locale);
  // After the name, which waits for a visitor during the build: there is no API then.
  const [contactLinks, languages, onSale] = await Promise.all([
    getContactLinks(),
    shownLanguages(),
    hasSales(),
  ]);
  return (
    <html lang={locale} className={fontVariables}>
      <body className="flex min-h-screen flex-col antialiased">
        <NextIntlClientProvider>
          <SiteHeader
            line={<InfoLine locale={locale} />}
            shopName={name}
            logo={shopPictures().logo}
            languages={languages}
            onSale={onSale}
          />
          <main className="mx-auto w-full max-w-310 flex-1 px-4 py-8 md:px-8 md:py-10">
            {children}
          </main>
          <SiteFooter shopName={name} contactLinks={contactLinks} languages={languages} />
          {analyticsOn() && <VisitCounter />}
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
