'use client';

import { LOCALES, OPTIONAL_LOCALES, PAGE_PLACEHOLDERS } from '@shop/contracts';
import type { EditedPage, Locale, OptionalLocale } from '@shop/contracts';
import { Alert, AlertDescription, Button, FormField } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { typedIn } from '../products/form-input';
import { InLanguage, LanguageTabs, Original } from '../staff/language-tabs';
import { fieldIn } from '../staff/languages';
import type { FormTexts } from '../staff/languages';
import { keepingTyped } from '../staff/lost-answer';
import { RichTextField } from '../staff/rich-text/rich-text-field';
import { useFirstInvalid } from '../staff/use-first-invalid';
import { useSeen } from '../staff/use-seen';
import { savePage } from './page-actions';
import { groupsOf, namesOf } from './page-fields';
import type { FieldName } from './page-fields';
import type { PageFormState } from './page-form-state';

interface PageFormProps {
  page: EditedPage;
  version: number;
  /** The saved texts by field name. */
  saved: FormTexts;
  /** Translations from before the Ukrainian text changed. */
  outdated: readonly OptionalLocale[];
  /** The front page only: whether the part about printing is shown. */
  printing?: boolean;
}

/** The texts of the front page or of a page of the footer (#734). */
export function PageForm({ page, version: current, saved, outdated, printing }: PageFormProps) {
  const t = useTranslations('Pages');
  const [state, run, pending] = useActionState(
    keepingTyped<PageFormState>(savePage, (form) => ({
      problem: 'unavailable',
      typed: typedIn(form, namesOf(page)),
      printing: form.get('printing') === 'on',
    })),
    {},
  );
  const version = useSeen(current, state, pending);
  const form = useFirstInvalid(state, pending);
  const values = state.typed ?? saved;
  const field = (language: Locale, field: FieldName) => {
    const name = fieldIn(language, field);
    const refusal = state.errors?.[name];
    return {
      name,
      label: t(`fields.${field}`),
      defaultValue: values[name] ?? '',
      error: refusal && t(`errors.${refusal.problem}`, { max: refusal.max ?? 0 }),
      ...(language !== 'uk' && { lang: language }),
    };
  };
  return (
    <form ref={form} action={run} className="flex max-w-3xl flex-col gap-6" noValidate>
      {/* Always there, so a screen reader hears the result when it appears. */}
      <div aria-live="polite" className="empty:hidden">
        {state.saved === true && (
          <Alert role="note">
            <AlertDescription>{t('saved')}</AlertDescription>
          </Alert>
        )}
        {(state.errors !== undefined || state.problem !== undefined) && (
          <Alert role="note" variant="destructive">
            <AlertDescription>
              {state.problem === undefined ? t('invalid') : t(`problems.${state.problem}`)}
            </AlertDescription>
          </Alert>
        )}
      </div>
      <input type="hidden" name="page" value={page} />
      <input type="hidden" name="version" value={version} />
      <LanguageTabs values={values} answer={state}>
        {OPTIONAL_LOCALES.filter((language) => outdated.includes(language)).map((language) => (
          <InLanguage key={language} language={language}>
            <Alert role="note">
              <AlertDescription>
                <p>{t('outdated')}</p>
                {/* Not ticked again after a save: the notice is gone then. */}
                <label className="flex min-h-11 items-center gap-3 text-foreground">
                  <input type="checkbox" name="checked" value={language} className="size-5" />
                  {t('checked')}
                </label>
              </AlertDescription>
            </Alert>
          </InLanguage>
        ))}
        {groupsOf(page).map(({ key, fields }) => (
          <fieldset key={key} className="flex min-w-0 flex-col gap-4">
            {key !== 'page' && (
              <legend className="mb-3 text-lg font-semibold">{t(`groups.${key}`)}</legend>
            )}
            {key === 'print' && (
              <label className="flex min-h-11 items-center gap-3">
                <input
                  type="checkbox"
                  name="printing"
                  className="size-5"
                  defaultChecked={state.printing ?? printing}
                />
                {t('printing')}
              </label>
            )}
            {LOCALES.map((language) => (
              <InLanguage key={language} language={language}>
                {fields.map(({ name }) => (
                  <div key={name} className="flex flex-col gap-4">
                    {name === 'text' ? (
                      <RichTextField
                        {...field(language, name)}
                        disabled={pending}
                        images={false}
                        details={PAGE_PLACEHOLDERS}
                      />
                    ) : (
                      <FormField {...field(language, name)} autoComplete="off" />
                    )}
                    {language !== 'uk' && <Original name={name} formatted={name === 'text'} />}
                  </div>
                ))}
              </InLanguage>
            ))}
          </fieldset>
        ))}
      </LanguageTabs>
      <Button type="submit" className="h-10 self-start px-4" disabled={pending}>
        {pending ? t('saving') : t('save')}
      </Button>
    </form>
  );
}
