'use client';

import { DEFAULT_LOCALE, LOCALES } from '@shop/contracts';
import type { Locale } from '@shop/contracts';
import { cn } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import { fieldIn, languagesOf, untranslated } from './languages';
import type { FormTexts, ListField } from './languages';
import { StaffRichText } from './rich-text/staff-rich-text';

interface Shown {
  readonly language: Locale;
  /** The form's texts as typed now. */
  readonly texts: FormTexts;
}

/** `null` in a form without tabs: every language is shown. */
const ShownLanguage = createContext<Shown | null>(null);

interface LanguageTabsProps {
  /** The switch's name, when the page has another one. */
  label?: string;
  /** The form's fields as it starts with them. */
  values: FormTexts;
  /** The form's last answer, a new object each time. */
  answer: { readonly errors?: object };
  /** Must stay the same object. */
  list?: ListField;
  children: ReactNode;
}

/**
 * Switches a form's texts between languages (#722). Everything stays in the form, so saving sends all
 * languages; `InLanguage` only hides the others. After a refusal it shows the language with the mistake.
 * Buttons, not ARIA tabs: the texts of one language are in several places of the form.
 */
export function LanguageTabs({ label, values, answer, list, children }: LanguageTabsProps) {
  const t = useTranslations('Languages');
  const box = useRef<HTMLDivElement>(null);
  const [language, setLanguage] = useState<Locale>(DEFAULT_LOCALE);
  const [texts, setTexts] = useState(values);
  const [seen, setSeen] = useState(answer);
  const refused = languagesOf(answer.errors, list);
  if (seen !== answer) {
    setSeen(answer);
    const [first] = refused;
    if (first !== undefined) setLanguage(first);
  }

  useEffect(() => {
    const form = box.current?.closest('form');
    if (form == null) return;
    let timer: number | undefined;
    // Lists and formatted texts are hidden fields, which React writes only after the event.
    const read = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const data = new FormData(form);
        setTexts((before) => {
          const now = Object.keys(before).map((name) => {
            const typed = data.get(name);
            return [name, typeof typed === 'string' ? typed : (before[name] ?? '')] as const;
          });
          return now.some(([name, text]) => text !== before[name])
            ? Object.fromEntries(now)
            : before;
        });
      });
    };
    read();
    form.addEventListener('input', read);
    form.addEventListener('click', read);
    return () => {
      window.clearTimeout(timer);
      form.removeEventListener('input', read);
      form.removeEventListener('click', read);
    };
  }, [answer]);

  return (
    <ShownLanguage value={{ language, texts }}>
      {/* The margin keeps a field that gets the focus from under the tabs. */}
      <div
        ref={box}
        className="flex flex-col gap-4 [&_:is(input,textarea,select,button,[role=textbox])]:scroll-mt-34"
      >
        <div
          role="group"
          aria-label={label ?? t('label')}
          className="sticky top-14 z-10 flex flex-wrap gap-x-4 border-b bg-background"
        >
          {LOCALES.map((option) => {
            const missing = untranslated(texts, option, list);
            return (
              <button
                key={option}
                type="button"
                aria-pressed={option === language}
                onClick={() => {
                  setLanguage(option);
                }}
                className={cn(
                  '-mb-px min-h-11 border-b-2 border-transparent text-sm hover:text-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset',
                  option === language && 'border-primary font-semibold',
                )}
              >
                {t(option)}
                {missing > 0 && (
                  <span className="font-normal text-muted-foreground">
                    {/* A phone has room for the number only: with the words the tabs take two rows. */}
                    <span aria-hidden="true" className="md:hidden">
                      {' '}
                      · {missing}
                    </span>
                    <span className="max-md:sr-only">
                      {' '}
                      · {t('untranslated', { count: missing })}
                    </span>
                  </span>
                )}
                {refused.includes(option) && (
                  <span className="font-normal text-destructive"> · {t('mistake')}</span>
                )}
              </button>
            );
          })}
        </div>
        {children}
      </div>
    </ShownLanguage>
  );
}

interface InLanguageProps {
  language: Locale;
  className?: string;
  children: ReactNode;
}

/** A part of the form with texts in one language. */
export function InLanguage({
  language,
  className = 'flex flex-col gap-4',
  children,
}: InLanguageProps) {
  const shown = useContext(ShownLanguage);
  return (
    <div hidden={shown !== null && shown.language !== language} className={className}>
      {children}
    </div>
  );
}

/** The Ukrainian text of a field, beside its translation. Nothing in a form without tabs. */
export function Original({ name, formatted = false }: { name: string; formatted?: boolean }) {
  const shown = useContext(ShownLanguage);
  return (
    <OriginalText text={shown?.texts[fieldIn(DEFAULT_LOCALE, name)] ?? ''} formatted={formatted} />
  );
}

export function OriginalText({ text, formatted = false }: { text: string; formatted?: boolean }) {
  const t = useTranslations('Languages');
  const shown = useContext(ShownLanguage);
  if (shown === null || text.trim() === '') return null;
  if (!formatted) {
    return (
      <p className="-mt-2 text-sm break-words text-muted-foreground">{t('original', { text })}</p>
    );
  }
  return (
    <details className="-mt-2 text-sm">
      <summary className="cursor-pointer py-1 underline underline-offset-4">
        {t('showOriginal')}
      </summary>
      <div className="mt-2 border-l-2 pl-4">
        <StaffRichText text={text} heading={3} />
      </div>
    </details>
  );
}
