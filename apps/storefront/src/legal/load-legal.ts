import 'server-only';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { DEFAULT_LOCALE } from '@shop/contracts';
import type { Locale } from '@shop/contracts';

import { shopFiles } from '../shop-files/shop-files';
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

/** The text a visitor of this language gets: the Ukrainian one where there is no translation. */
export async function loadLegalText(page: LegalPage, locale: Locale): Promise<string> {
  const text = (await startLegalText(page, locale)) ?? (await startLegalText(page, DEFAULT_LOCALE));
  if (text === undefined) throw new Error(`No Ukrainian text of ${page}`);
  return text;
}
