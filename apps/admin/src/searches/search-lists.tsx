'use client';

import type { AdminSearches } from '@shop/contracts';
import { MAX_POPULAR_SEARCH_LENGTH } from '@shop/contracts';
import { Alert, AlertDescription, Button, FormField } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { changeSearch } from './search-actions';

/** What customers often search for, and what staff keep from them (#488). */
export function SearchLists({ popular, hidden }: AdminSearches) {
  const t = useTranslations('Searches');
  const [state, run, pending] = useActionState(changeSearch, {});
  const { action, result, query = '' } = state;
  return (
    <div className="flex max-w-3xl flex-col gap-10">
      {/* Always there, so a screen reader hears the message when it appears. */}
      <div aria-live="polite" className="empty:hidden">
        {result !== undefined && (
          <Alert role="note" variant={result === 'done' ? 'default' : 'destructive'}>
            <AlertDescription className="break-words">
              {result === 'done'
                ? action !== undefined && t(`${action}.done`, { query })
                : t(`refusals.${result}`)}
            </AlertDescription>
          </Alert>
        )}
      </div>
      <section aria-labelledby="popular" className="flex flex-col gap-3">
        <h2 id="popular" className="text-lg font-semibold">
          {t('popular')}
        </h2>
        <p className="text-sm text-muted-foreground">{t('popularAbout')}</p>
        {popular.length === 0 ? (
          <p className="text-sm">{t('noPopular')}</p>
        ) : (
          <ul className="flex flex-col divide-y border-y">
            {popular.map((search) => (
              <li
                key={`${search.locale} ${search.query}`}
                className="flex items-center justify-between gap-4 py-2 text-sm"
              >
                <div className="min-w-0">
                  <span className="font-medium break-words">{search.query}</span>
                  <div className="text-muted-foreground">
                    {t(`locales.${search.locale}`)} · {t('times', { count: search.searches })}
                  </div>
                </div>
                <form action={run} className="shrink-0">
                  <input type="hidden" name="query" value={search.query} />
                  <Button
                    type="submit"
                    variant="outline"
                    className="h-10 px-4"
                    disabled={pending}
                    aria-label={t('hide.named', { query: search.query })}
                  >
                    {t('hide.button')}
                  </Button>
                </form>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby="hidden" className="flex flex-col gap-3">
        <h2 id="hidden" className="text-lg font-semibold">
          {t('hidden')}
        </h2>
        <p className="text-sm text-muted-foreground">{t('hiddenAbout')}</p>
        <form action={run} className="flex max-w-xl flex-col gap-3" noValidate>
          <input type="hidden" name="typed" value="yes" />
          <FormField
            name="query"
            label={t('field')}
            hint={t('fieldHint')}
            maxLength={MAX_POPULAR_SEARCH_LENGTH}
            autoComplete="off"
            required
            defaultValue={state.typed}
            error={state.invalid ? t('invalid') : undefined}
          />
          <Button type="submit" className="h-10 self-start px-4" disabled={pending}>
            {pending ? t('working') : t('hide.button')}
          </Button>
        </form>
        {hidden.length === 0 ? (
          <p className="text-sm">{t('noHidden')}</p>
        ) : (
          <ul className="flex flex-col divide-y border-y">
            {hidden.map((search) => (
              <li key={search.id} className="flex items-center justify-between gap-4 py-2 text-sm">
                <span className="min-w-0 font-medium break-words">{search.query}</span>
                <form action={run} className="shrink-0">
                  <input type="hidden" name="id" value={search.id} />
                  <input type="hidden" name="query" value={search.query} />
                  <Button
                    type="submit"
                    variant="outline"
                    className="h-10 px-4"
                    disabled={pending}
                    aria-label={t('show.named', { query: search.query })}
                  >
                    {t('show.button')}
                  </Button>
                </form>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
