import type { Metadata } from 'next';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale, getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';

import { fontVariables } from './fonts';

import './globals.css';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('App');
  return {
    title: { default: t('name'), template: `%s | ${t('name')}` },
    // Staff-only app: never indexed (also sent as an X-Robots-Tag header, see next.config.ts).
    robots: { index: false, follow: false },
  };
}

/**
 * In the staff member's language, with no locale in the addresses (ADR 0054). The staff pages' frame
 * is `(staff)/layout.tsx`; `/login` has none.
 */
export default async function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang={await getLocale()} className={fontVariables}>
      <body className="min-h-screen antialiased">
        <NextIntlClientProvider>{children}</NextIntlClientProvider>
      </body>
    </html>
  );
}
