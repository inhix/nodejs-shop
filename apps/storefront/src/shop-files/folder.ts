import { readdirSync } from 'node:fs';

import { ConfigValidationError } from '../config';

/** What a folder of `SHOP_FILES_DIR` holds, without hidden files and notes in `README.md`. */
export function entriesIn(directory: string): { files: string[]; folders: string[] } {
  try {
    const entries = readdirSync(/* turbopackIgnore: true */ directory, { withFileTypes: true })
      .filter(({ name }) => !name.startsWith('.') && name !== 'README.md')
      .toSorted((a, b) => (a.name < b.name ? -1 : 1));
    return {
      files: entries.filter((entry) => !entry.isDirectory()).map(({ name }) => name),
      folders: entries.filter((entry) => entry.isDirectory()).map(({ name }) => name),
    };
  } catch {
    throw new ConfigValidationError(['SHOP_FILES_DIR: a folder cannot be read']);
  }
}
