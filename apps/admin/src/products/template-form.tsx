'use client';

import { MAX_EXTRA_SPECS } from '@shop/contracts';
import type { DetailsTemplate } from '@shop/contracts';
import { Button, FormField, Input } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState, useState } from 'react';

import { keepingTyped } from '../staff/lost-answer';
import { useSeen } from '../staff/use-seen';
import { FormResult } from './form-result';
import { saveTemplate } from './template-actions';
import type { TemplateState, TypedField } from './template-state';

const send = keepingTyped<TemplateState>(saveTemplate, (form) => {
  const name = form.get('name');
  return { problem: 'unavailable', name: typeof name === 'string' ? name : '' };
});

const EMPTY: TypedField = { uk: '', en: '' };

/** A template's name and fields; a new one without `template`. */
export function TemplateForm({ template }: { template?: DetailsTemplate }) {
  const t = useTranslations('Templates');
  const [state, run, pending] = useActionState(send, {});
  const version = useSeen(template?.version, state, pending);
  // The key keeps each row's inputs its own when one above it is removed.
  const [rows, setRows] = useState(() =>
    (template?.fields ?? [EMPTY]).map(({ uk, en = '' }, key) => ({ key, uk, en })),
  );
  return (
    <form action={run} className="flex max-w-xl flex-col gap-4" noValidate>
      <fieldset disabled={pending} className="contents">
        {template !== undefined && (
          <>
            <input type="hidden" name="id" value={template.id} />
            <input type="hidden" name="version" value={version} />
          </>
        )}
        <input
          type="hidden"
          name="fields"
          value={JSON.stringify(rows.map(({ uk, en }) => ({ uk, en })))}
        />
        <FormField
          name="name"
          label={t('name')}
          hint={t('nameHint')}
          defaultValue={state.name ?? template?.name}
          maxLength={100}
          autoComplete="off"
          required
        />
        {rows.map((row, index) => (
          <div
            key={row.key}
            role="group"
            aria-label={t('field', { number: index + 1 })}
            className="grid grid-cols-2 items-end gap-2"
          >
            {(['uk', 'en'] as const).map((language) => (
              <label key={language} className="flex flex-col gap-1 text-sm">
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
                  lang={language === 'en' ? 'en' : undefined}
                />
              </label>
            ))}
            <Button
              type="button"
              variant="outline"
              className="justify-self-start"
              onClick={() => {
                setRows(rows.filter(({ key }) => key !== row.key));
              }}
            >
              {t('removeField')}
            </Button>
          </div>
        ))}
        {rows.length < MAX_EXTRA_SPECS && (
          <Button
            type="button"
            variant="outline"
            className="self-start"
            onClick={() => {
              const key = Math.max(-1, ...rows.map((row) => row.key)) + 1;
              setRows([...rows, { key, ...EMPTY }]);
            }}
          >
            {t('addField')}
          </Button>
        )}
        <FormResult state={state} problem={state.problem && t(`problems.${state.problem}`)} />
        <Button type="submit" className="h-10 self-start px-4">
          {pending ? t('working') : t('save')}
        </Button>
      </fieldset>
    </form>
  );
}
