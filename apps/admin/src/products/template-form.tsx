'use client';

import { DEFAULT_LOCALE, LOCALES, MAX_EXTRA_SPECS } from '@shop/contracts';
import type { DetailsTemplate } from '@shop/contracts';
import { Button, FormField, Input } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState, useMemo, useState } from 'react';

import { InLanguage, LanguageTabs, OriginalText } from '../staff/language-tabs';
import type { ListField } from '../staff/languages';
import { keepingTyped } from '@shop/next-session/lost-answer';
import { useSeen } from '../staff/use-seen';
import { FormResult } from './form-result';
import { saveTemplate } from './template-actions';
import { fieldsText, typedField, typedFieldsIn } from './template-state';
import type { TemplateState, TypedField } from './template-state';

const send = keepingTyped<TemplateState>(saveTemplate, (form) => {
  const name = form.get('name');
  return { problem: 'unavailable', name: typeof name === 'string' ? name : '' };
});

const FIELDS_LIST: ListField = {
  name: 'fields',
  untranslated: (value, language) =>
    typedFieldsIn(value).filter((field) => field.uk.trim() !== '' && field[language].trim() === '')
      .length,
};

const EMPTY: TypedField = { uk: '', en: '', ru: '' };

/** A template's name and fields; a new one without `template`. */
export function TemplateForm({ template }: { template?: DetailsTemplate }) {
  const t = useTranslations('Templates');
  const [state, run, pending] = useActionState(send, {});
  const version = useSeen(template?.version, state, pending);
  // The key keeps each row's inputs its own when one above it is removed.
  const [rows, setRows] = useState(() =>
    (template?.fields ?? [EMPTY]).map((field, key) => ({ key, ...typedField(field) })),
  );
  // After a new template is added, the form is empty for the next one.
  const [added, setAdded] = useState({ state, count: 0 });
  if (!pending && added.state !== state) {
    const done = state.saved === true && template === undefined;
    setAdded({ state, count: added.count + (done ? 1 : 0) });
    if (done) setRows([{ key: 0, ...EMPTY }]);
  }
  // What is refused about the fields is about their Ukrainian names: only those are required.
  const answer = useMemo(
    () => (state.problem?.startsWith('fields_') === true ? { errors: { fields: true } } : {}),
    [state],
  );
  const fields = fieldsText(rows);
  return (
    <form action={run} className="flex max-w-xl flex-col gap-4" noValidate>
      <fieldset disabled={pending} className="contents">
        {template !== undefined && (
          <>
            <input type="hidden" name="id" value={template.id} />
            <input type="hidden" name="version" value={version} />
          </>
        )}
        <input type="hidden" name="fields" value={fields} />
        <FormField
          name="name"
          label={t('name')}
          hint={t('nameHint')}
          defaultValue={state.name ?? template?.name}
          maxLength={100}
          autoComplete="off"
          required
        />
        <LanguageTabs key={added.count} values={{ fields }} answer={answer} list={FIELDS_LIST}>
          {rows.map((row, index) => (
            <div
              key={row.key}
              role="group"
              aria-label={t('field', { number: index + 1 })}
              className="flex flex-col gap-2"
            >
              {LOCALES.map((language) => (
                <InLanguage key={language} language={language} className="flex flex-col gap-3">
                  <label className="flex flex-col gap-1 text-sm">
                    {t(`fieldName.${language}`)}
                    <Input
                      value={row[language]}
                      onChange={({ target }) => {
                        setRows(
                          rows.map((other) =>
                            other.key === row.key ? { ...row, [language]: target.value } : other,
                          ),
                        );
                      }}
                      maxLength={200}
                      autoComplete="off"
                      lang={language}
                    />
                  </label>
                  {language !== DEFAULT_LOCALE && <OriginalText text={row.uk} />}
                </InLanguage>
              ))}
              <InLanguage language="uk" className="flex">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setRows(rows.filter(({ key }) => key !== row.key));
                  }}
                >
                  {t('removeField')}
                </Button>
              </InLanguage>
            </div>
          ))}
          {rows.length < MAX_EXTRA_SPECS && (
            <InLanguage language="uk" className="flex">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  const key = Math.max(-1, ...rows.map((row) => row.key)) + 1;
                  setRows([...rows, { key, ...EMPTY }]);
                }}
              >
                {t('addField')}
              </Button>
            </InLanguage>
          )}
        </LanguageTabs>
        <FormResult state={state} problem={state.problem && t(`problems.${state.problem}`)} />
        <Button type="submit" className="h-10 self-start px-4">
          {pending ? t('working') : t('save')}
        </Button>
      </fieldset>
    </form>
  );
}
