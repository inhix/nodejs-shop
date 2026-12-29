import 'server-only';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { DEFAULT_LOCALE, LOCALES } from '@shop/contracts';
import type { Locale } from '@shop/contracts';

import { shopFiles } from '../shop-files/shop-files';
import { analyticsOn } from '../analytics/umami';
import { forAnalytics, titleAndText } from './legal-text';
import type { LegalPage } from './legal-text';

/**
 * A legal text's Markdown (#340): the shop's own (#666), else the general one from `content/legal/{locale}/{page}.md` next to the app. The
 * standalone build ships the folder (`outputFileTracingIncludes`); its server runs from the
 * app's directory, as `next dev` does. Read once per process.
 */
const texts = new Map<string, Promise<string>>();

/** The text in this very language; undefined where the shop's own files have no such translation. */
export function startLegalText(page: LegalPage, locale: Locale): Promise<string | undefined> {
  const key = `${locale}/${page}` as const;
  const own = shopFiles().legalTexts;
  if (own !== undefined) return Promise.resolve(own.get(key));
  let text = texts.get(key);
  if (text === undefined) {
    text = readFile(join(process.cwd(), 'content', 'legal', locale, `${page}.md`), 'utf8');
    texts.set(key, text);
  }
  return text;
}

/** A page nobody has edited, as the API gives an edited one. */
export interface StartPage {
  /** Ukrainian where there is no translation. */
  readonly language: Locale;
  /** The languages it has a text in. */
  readonly languages: readonly Locale[];
  readonly text: { readonly title: string; readonly text: string };
}

/** What a visitor of this language gets. */
export async function loadLegalText(page: LegalPage, locale: Locale): Promise<StartPage> {
  const texts = await Promise.all(
    LOCALES.map(async (language) => ({ language, source: await startLegalText(page, language) })),
  );
  const there = texts.flatMap(({ language, source }) =>
    source === undefined ? [] : [{ language, source }],
  );
  const shown =
    there.find(({ language }) => language === locale) ??
    there.find(({ language }) => language === DEFAULT_LOCALE);
  if (shown === undefined) throw new Error(`No Ukrainian text of ${page}`);
  return {
    language: shown.language,
    languages: there.map(({ language }) => language),
    text: titleAndText(forAnalytics(shown.source, analyticsOn())),
  };
}
