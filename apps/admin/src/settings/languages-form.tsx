'use client';

import { OPTIONAL_LOCALES } from '@shop/contracts';
import type { AdminLanguages, OptionalLocale, SaveLanguagesRequest } from '@shop/contracts';
import { answerOr } from '@shop/next-session/lost-answer';
import { Alert, AlertDescription, Button } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { startTransition, useActionState, useState } from 'react';

import { saveLanguages } from './languages-actions';
import type { LanguagesState } from './languages-actions';
import { useLastSaved } from './use-last-saved';

const send = (previous: LanguagesState, chosen: SaveLanguagesRequest) =>
  answerOr<LanguagesState>(
    () => saveLanguages(previous, chosen),
    () => ({ result: 'unavailable' }),
  );

/** Which languages customers can choose (#729). Ukrainian is the main one and always on. */
export function LanguagesForm({ languages: loaded }: { languages: AdminLanguages }) {
  const t = useTranslations('LanguageSettings');
  const [state, run, pending] = useActionState(send, {});
  const { result } = state;
  const languages = useLastSaved(loaded, state, pending);
  return (
    <section aria-labelledby="languages" className="flex max-w-3xl flex-col gap-3">
      <h2 id="languages" className="text-lg font-semibold">
        {t('title')}
      </h2>
      <p className="text-sm text-muted-foreground">{t('about')}</p>
      {/* What was saved starts anew, as the API stored it. */}
      <Choices
        key={languages.version}
        off={languages.off}
        pending={pending}
        onSave={(off) => {
          startTransition(() => {
            run({ version: languages.version, off: [...off] });
          });
        }}
      />
      {/* Always there, so a screen reader hears the message when it appears. */}
      <div aria-live="polite" className="empty:hidden">
        {result !== undefined && !pending && (
          <Alert role="note" variant={result === 'done' ? 'default' : 'destructive'}>
            <AlertDescription>{t(`results.${result}`)}</AlertDescription>
          </Alert>
        )}
      </div>
    </section>
  );
}

interface ChoicesProps {
  off: readonly OptionalLocale[];
  pending: boolean;
  onSave: (off: readonly OptionalLocale[]) => void;
}

function Choices({ off: saved, pending, onSave }: ChoicesProps) {
  const t = useTranslations('LanguageSettings');
  const [off, setOff] = useState(saved);
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!pending) onSave(off);
      }}
    >
      <ul className="flex flex-col divide-y border-y">
        <li className="flex items-center gap-3 py-3">
          <input type="checkbox" id="language-uk" className="size-5" checked disabled readOnly />
          <label htmlFor="language-uk">{t('names.uk')}</label>
          <span className="text-sm text-muted-foreground">{t('always')}</span>
        </li>
        {OPTIONAL_LOCALES.map((language) => (
          <li key={language}>
            <label className="flex items-center gap-3 py-3">
              <input
                type="checkbox"
                className="size-5"
                checked={!off.includes(language)}
                onChange={({ target }) => {
                  const next = new Set(off);
                  if (target.checked) next.delete(language);
                  else next.add(language);
                  setOff([...next]);
                }}
              />
              {t(`names.${language}`)}
            </label>
          </li>
        ))}
      </ul>
      <Button type="submit" className="h-10 self-start px-4" disabled={pending}>
        {pending ? t('saving') : t('save')}
      </Button>
    </form>
  );
}
