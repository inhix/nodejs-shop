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

export function loadLegalText(page: LegalPage, locale: Locale): Promise<string> {
  const key = `${locale}/${page}` as const;
  const own = shopFiles().legalTexts;
  const ownText = own?.get(key) ?? own?.get(`${DEFAULT_LOCALE}/${page}`);
  if (ownText !== undefined) return Promise.resolve(ownText);
  let text = texts.get(key);
  if (text === undefined) {
    text = readFile(join(process.cwd(), 'content', 'legal', locale, `${page}.md`), 'utf8');
    texts.set(key, text);
  }
  return text;
}
