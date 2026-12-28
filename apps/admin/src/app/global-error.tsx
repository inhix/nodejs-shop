'use client';

import { Button } from '@shop/ui';

import { fontVariables } from './fonts';

import './globals.css';

/**
 * Takes the root layout's place when that throws. The words are here, not in `messages/uk.json`:
 * loading the messages may be what failed. In Ukrainian for everyone: the language is not known here.
 */
export default function GlobalErrorPage({ retry }: { retry: () => void }) {
  return (
    <html lang="uk" className={fontVariables}>
      <body className="min-h-screen antialiased">
        <title>Сталася помилка</title>
        <main className="mx-auto flex w-full max-w-xl flex-col items-start gap-4 px-4 py-16">
          <h1 className="text-2xl font-semibold">Не вдалося показати сторінку</h1>
          <p>
            Якщо ви щойно щось зберігали, дія могла спрацювати: перевірте це, перш ніж повторювати.
          </p>
          <Button type="button" className="h-10 px-4" onClick={retry}>
            Оновити сторінку
          </Button>
        </main>
      </body>
    </html>
  );
}
