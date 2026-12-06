import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

const ROOT = join(import.meta.dirname, '..');

/**
 * Every file under `dir`, skipping build output and dependencies.
 * @param {string} dir
 * @returns {Promise<string[]>}
 */
async function files(dir) {
  const entries = await readdir(join(ROOT, dir), { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => !/[/\\](node_modules|\.next|dist)[/\\]/.test(path));
}

// Next.js copies every NEXT_PUBLIC_ variable into the JavaScript it sends to browsers. The apps
// have none: their settings (API_URL) are read on the server only. A secret named that way would
// ship to every visitor, with no test, lint or type error to stop it (#128, F7). A deliberate
// public value needs this test changed, and a reviewer to agree.
await test('the frontends use no NEXT_PUBLIC_ variables', async () => {
  const sources = [
    ...(await files('apps/storefront/src')),
    ...(await files('apps/admin/src')),
    join(ROOT, 'apps/storefront/next.config.ts'),
    join(ROOT, 'apps/admin/next.config.ts'),
    join(ROOT, '.env.example'),
  ];
  assert.ok(sources.length > 10, 'expected to scan the apps');
  const found = [];
  for (const path of sources) {
    const text = await readFile(path, 'utf8');
    // A variable name, not the warning in config.ts that names the prefix itself.
    if (/NEXT_PUBLIC_[A-Z0-9_]/.test(text)) found.push(path);
  }
  assert.deepEqual(found, []);
});
