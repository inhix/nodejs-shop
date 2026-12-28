'use client';

import { PRODUCT_TEXT_HINT_MAX } from '@shop/contracts';
import type { AdminProduct, ProductText, ProductTextAction } from '@shop/contracts';
import { Button, FormField } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';

import type { CategoryOption } from '../categories/category-tree';
import { setField } from '../staff/rich-text/set-field';
import { HINT_FIELD, productTextRequest, suggestText } from './product-text-request';
import type { ProductTextProblem } from './product-text-request';
import { StaffRichText } from '../staff/rich-text/staff-rich-text';

/** The form's fields a suggestion goes into: a translation into its language's own. */
const TARGETS = {
  uk: { name: 'nameUk', description: 'descriptionUk' },
  en: { name: 'nameEn', description: 'descriptionEn' },
  ru: { name: 'nameRu', description: 'descriptionRu' },
} as const;

const ACTIONS: Readonly<Record<keyof typeof TARGETS, readonly ProductTextAction[]>> = {
  uk: ['write', 'improve', 'shorten'],
  en: ['translate'],
  ru: ['translate'],
};

type State =
  | { readonly at: 'rest' | 'inserted' }
  | { readonly at: 'working'; readonly action: ProductTextAction }
  | { readonly at: 'suggested'; readonly text: ProductText }
  | { readonly at: 'failed'; readonly problem: ProductTextProblem };

interface ProductTextHelperProps {
  /** The language of the description above. */
  language: keyof typeof TARGETS;
  product: AdminProduct;
  categories: readonly CategoryOption[];
}

/**
 * The helper under a description (#563). It reads the form as it is now and shows a suggestion;
 * «Вставити» only fills the fields, and the person saves the form themselves.
 */
export function ProductTextHelper({ language, product, categories }: ProductTextHelperProps) {
  const t = useTranslations('ProductTexts');
  const box = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<State>({ at: 'rest' });
  const working = state.at === 'working';

  const run = async (action: ProductTextAction) => {
    const form = box.current?.closest('form');
    if (working || form == null) return;
    setState({ at: 'working', action });
    const request = {
      ...productTextRequest(action, new FormData(form), product, categories),
      ...(language !== 'uk' && { into: language }),
    };
    const answer = await suggestText(request);
    setState(
      answer.ok
        ? { at: 'suggested', text: answer.text }
        : { at: 'failed', problem: answer.problem },
    );
  };

  /** The formatted text's own element: the form's field is hidden (#636). */
  const focusDescription = () => {
    document.getElementById(`field-${TARGETS[language].description}`)?.focus();
  };
  const insert = (text: ProductText) => {
    const form = box.current?.closest('form');
    if (form == null) return;
    for (const part of ['name', 'description'] as const) {
      const value = text[part];
      if (value !== undefined) setField(form, TARGETS[language][part], value);
    }
    setState({ at: 'inserted' });
    focusDescription();
  };

  return (
    <div
      ref={box}
      role="group"
      aria-label={t(`title.${language}`)}
      className="flex flex-col gap-3 border-l-2 pl-4"
    >
      {language === 'uk' && (
        <FormField
          name={HINT_FIELD}
          label={t('hint')}
          placeholder={t('hintPlaceholder')}
          maxLength={PRODUCT_TEXT_HINT_MAX}
          autoComplete="off"
          onKeyDown={(event) => {
            // Enter in a field saves the whole form; here it means "write".
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void run('write');
          }}
        />
      )}
      <div className="flex flex-wrap gap-2">
        {ACTIONS[language].map((action) => (
          <Button
            key={action}
            type="button"
            variant="outline"
            // Not `disabled`: the button would lose the focus.
            aria-disabled={working}
            onClick={() => {
              void run(action);
            }}
          >
            {working && state.action === action ? t('working') : t(`actions.${action}`)}
          </Button>
        ))}
      </div>
      <div aria-live="polite" className="empty:hidden">
        {state.at === 'suggested' && (
          <Suggestion
            text={state.text}
            language={language}
            onInsert={insert}
            onCancel={() => {
              setState({ at: 'rest' });
              focusDescription();
            }}
          />
        )}
        {state.at === 'inserted' && <p className="text-sm">{t('inserted')}</p>}
        {state.at === 'failed' && (
          <p className="text-sm text-destructive">{t(`problems.${state.problem}`)}</p>
        )}
      </div>
    </div>
  );
}

interface SuggestionProps {
  text: ProductText;
  language: keyof typeof TARGETS;
  onInsert: (text: ProductText) => void;
  onCancel: () => void;
}

function Suggestion({ text, language, onInsert, onCancel }: SuggestionProps) {
  const t = useTranslations('ProductTexts');
  return (
    <div className="flex flex-col gap-3 bg-muted p-4 text-sm">
      <p className="font-medium">{t('suggestion')}</p>
      <div lang={language} className="flex flex-col gap-2 break-words">
        {text.name !== undefined && <p className="font-medium">{text.name}</p>}
        {text.description !== undefined && <StaffRichText text={text.description} heading={3} />}
      </div>
      <p className="text-muted-foreground">{t('check')}</p>
      <div className="flex gap-2">
        <Button
          type="button"
          onClick={() => {
            onInsert(text);
          }}
        >
          {t('insert')}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          {t('cancel')}
        </Button>
      </div>
    </div>
  );
}
