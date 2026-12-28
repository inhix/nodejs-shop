import 'server-only';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Locale } from '@shop/contracts';

import { routing } from '../i18n/routing';
import { entriesIn } from '../shop-files/folder';
import { LEGAL_PAGES, legalTextProblem } from './legal-text';
import type { LegalPage } from './legal-text';

/** Every page in the languages the shop has it in, by `{locale}/{page}`. */
export type LegalTexts = ReadonlyMap<`${Locale}/${LegalPage}`, string>;

/**
 * The shop's own legal texts (#666): `{locale}/{page}.md` for every page, so that the general texts of
 * this repository never stand beside them. A translation may be left out as a whole: its pages then
 * show the Ukrainian text, the binding one (#729). What is wrong is added to `issues`.
 */
export function readLegalTexts(directory: string, issues: string[]): LegalTexts {
  const texts = new Map<`${Locale}/${LegalPage}`, string>();
  const { files, folders } = entriesIn(directory);
  const locales: readonly string[] = routing.locales;
  for (const name of [...files, ...folders.filter((folder) => !locales.includes(folder))]) {
    issues.push(`legal/${name}: expected only the folders ${locales.join(', ')}`);
  }
  for (const locale of routing.locales) {
    if (locale !== routing.defaultLocale && !folders.includes(locale)) continue;
    const present = folders.includes(locale) ? entriesIn(join(directory, locale)) : undefined;
    const names = [...(present?.files ?? []), ...(present?.folders ?? [])];
    const expected = LEGAL_PAGES.map((page) => `${page}.md`);
    for (const name of names.filter((other) => !expected.includes(other))) {
      issues.push(`legal/${locale}/${name}: expected ${expected.join(', ')}`);
    }
    for (const page of LEGAL_PAGES) {
      const file = `legal/${locale}/${page}.md`;
      if (!names.includes(`${page}.md`)) {
        issues.push(`${file}: is missing, a language needs all its pages`);
        continue;
      }
      const text = readText(join(directory, locale, `${page}.md`));
      const problem = text === undefined ? 'cannot be read as UTF-8 text' : legalTextProblem(text);
      if (problem !== undefined) issues.push(`${file}: ${problem}`);
      else texts.set(`${locale}/${page}`, text ?? '');
    }
  }
  return texts;
}

/** Strict: a file saved in a Windows encoding would show as question marks. */
function readText(path: string): string | undefined {
  try {
    const bytes = readFileSync(/* turbopackIgnore: true */ path);
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim();
  } catch {
    return undefined;
  }
}
