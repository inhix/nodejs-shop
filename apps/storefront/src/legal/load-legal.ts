import 'server-only';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Locale } from '@shop/contracts';

import type { LegalPage } from './legal-text';

/**
 * A legal text's Markdown (#340), from `content/legal/{locale}/{page}.md` next to the app. The
 * standalone build ships the folder (`outputFileTracingIncludes`); its server runs from the
 * app's directory, as `next dev` does. Read once per process.
 */
const texts = new Map<string, Promise<string>>();

export function loadLegalText(page: LegalPage, locale: Locale): Promise<string> {
  const key = `${locale}/${page}`;
  let text = texts.get(key);
  if (text === undefined) {
    text = readFile(join(process.cwd(), 'content', 'legal', locale, `${page}.md`), 'utf8');
    texts.set(key, text);
  }
  return text;
}
