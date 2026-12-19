import type { Metadata } from 'next';
import type { ReactNode } from 'react';

import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Адмін-панель', template: '%s | Адмін-панель' },
  // Staff-only app: never indexed (also sent as an X-Robots-Tag header, see next.config.ts).
  robots: { index: false, follow: false },
};

/** Staff work in Ukrainian only, so the admin has no locale routing (ADR 0025). */
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="uk">
      <body className="flex min-h-screen flex-col antialiased">
        <header className="border-b">
          <div className="mx-auto flex h-14 max-w-6xl items-center px-4">
            <span className="text-lg font-semibold">Адмін-панель</span>
          </div>
        </header>
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8">{children}</main>
      </body>
    </html>
  );
}
