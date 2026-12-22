import type { Metadata } from 'next';
import { NextIntlClientProvider } from 'next-intl';
import { getTranslations } from 'next-intl/server';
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
 * Staff work in Ukrainian only, so the admin has no locale routing (ADR 0025); the copy is in
 * `messages/uk.json`. The staff pages' frame is `(staff)/layout.tsx`; `/login` has none.
 */
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="uk" className={fontVariables}>
      <body className="min-h-screen antialiased">
        <NextIntlClientProvider>{children}</NextIntlClientProvider>
      </body>
    </html>
  );
}
