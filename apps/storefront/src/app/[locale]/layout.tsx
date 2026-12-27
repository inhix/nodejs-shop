import type { Metadata } from 'next';
import { hasLocale, NextIntlClientProvider } from 'next-intl';
import { notFound } from 'next/navigation';

import { routing } from '../../i18n/routing';
import { fontVariables } from '../../site/fonts';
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
  return { title: { default: name, template: `%s | ${name}` } };
}

/** The root layout: every page is under `[locale]` (ADR 0025). */
export default async function LocaleLayout({ children, params }: LayoutProps<'/[locale]'>) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) {
    notFound();
  }
  const name = await shopName(locale);
  return (
    <html lang={locale} className={fontVariables}>
      <body className="flex min-h-screen flex-col antialiased">
        <NextIntlClientProvider>
          <SiteHeader shopName={name} />
          <main className="mx-auto w-full max-w-310 flex-1 px-4 py-8 md:px-8 md:py-10">
            {children}
          </main>
          <SiteFooter shopName={name} />
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
