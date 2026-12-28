import { LOCALES } from '@shop/contracts';
import type { EditedPage, HomeContent, Locale, PageContent } from '@shop/contracts';

import { fieldIn, fieldsWith, inEvery } from '../staff/languages';
import type { FormTexts } from '../staff/languages';

type Fact = 'cut' | 'sample' | 'delivery';
type Step = 'file' | 'fabric' | 'length';

const FACT_PARTS = ['title', 'text', 'short', 'shortText'] as const;
const STEP_PARTS = ['title', 'text'] as const;

/** A text of a page: a message key under `Pages.fields`. */
export type FieldName =
  | 'label'
  | 'title'
  | 'intro'
  | 'text'
  | 'description'
  | `${Fact}${Capitalize<(typeof FACT_PARTS)[number]>}`
  | `${Step | 'print'}${Capitalize<(typeof STEP_PARTS)[number]>}`;

/** A field of the form and where its text is in the page. */
export interface PageField {
  readonly name: FieldName;
  readonly path: string;
}

/** Fields under one heading. */
export interface FieldGroup {
  readonly key: Fact | Step | 'top' | 'print' | 'google' | 'page';
  readonly fields: readonly PageField[];
}

function capitalized<Text extends string>(text: Text) {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}` as Capitalize<Text>;
}

const plain = (name: FieldName): PageField => ({ name, path: name });

const fact = (name: Fact): FieldGroup => ({
  key: name,
  fields: FACT_PARTS.map((part) => ({
    name: `${name}${capitalized(part)}` as const,
    path: `facts.${name}.${part}`,
  })),
});

const step = (name: Step): FieldGroup => ({
  key: name,
  fields: STEP_PARTS.map((part) => ({
    name: `${name}${capitalized(part)}` as const,
    path: `print.steps.${name}.${part}`,
  })),
});

/** The front page's texts in the order the page has them (#734). */
export const HOME_GROUPS: readonly FieldGroup[] = [
  { key: 'top', fields: [plain('label'), plain('title'), plain('intro')] },
  fact('cut'),
  fact('sample'),
  fact('delivery'),
  {
    key: 'print',
    fields: [
      { name: 'printTitle', path: 'print.title' },
      { name: 'printText', path: 'print.text' },
    ],
  },
  step('file'),
  step('fabric'),
  step('length'),
  { key: 'google', fields: [plain('description')] },
];

export const TEXT_GROUPS: readonly FieldGroup[] = [
  { key: 'page', fields: [plain('title'), plain('text')] },
];

export function groupsOf(page: EditedPage): readonly FieldGroup[] {
  return page === 'home' ? HOME_GROUPS : TEXT_GROUPS;
}

export function fieldsOf(page: EditedPage): readonly PageField[] {
  return groupsOf(page).flatMap(({ fields }) => fields);
}

/** The form's fields in every language, by name. */
export function namesOf(page: EditedPage): string[] {
  return inEvery(...fieldsOf(page).map(({ name }) => name));
}

/** The saved texts as the form's fields hold them. */
export function valuesOf(page: EditedPage, { texts }: HomeContent | PageContent): FormTexts {
  return Object.assign(
    {},
    ...fieldsOf(page).map(({ name, path }) =>
      fieldsWith(name, {
        uk: textAt(texts.uk, path),
        en: textAt(texts.en, path),
        ru: textAt(texts.ru, path),
      }),
    ),
  ) as FormTexts;
}

function textAt(text: unknown, path: string): string {
  const found = path
    .split('.')
    .reduce<unknown>((inside, key) => (inside as Record<string, unknown> | undefined)?.[key], text);
  return typeof found === 'string' ? found : '';
}

/** What was typed as a request has it: a translation without a single word is left out. */
export function textsFrom(page: EditedPage, typed: FormTexts): Partial<Record<Locale, object>> {
  const fields = fieldsOf(page);
  return Object.fromEntries(
    LOCALES.flatMap((language) => {
      const text = (name: string) => typed[fieldIn(language, name)] ?? '';
      if (language !== 'uk' && fields.every(({ name }) => text(name) === '')) return [];
      const whole = {};
      for (const { name, path } of fields) put(whole, path.split('.'), text(name));
      return [[language, whole]];
    }),
  );
}

function put(into: Record<string, unknown>, [key = '', ...rest]: string[], text: string): void {
  if (rest.length === 0) into[key] = text;
  else put((into[key] ??= {}) as Record<string, unknown>, rest, text);
}
