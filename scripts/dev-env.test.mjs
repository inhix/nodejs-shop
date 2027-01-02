import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { devAppEnv, MAX_SLOTS, slotPorts } from './dev-ports.mjs';

// turbo runs in strict env mode for every task, so a variable `pnpm dev` sets but turbo.json
// does not list never reaches the app: the admin app stayed on 3002 that way (#120).
await test('turbo passes every variable pnpm dev sets to the apps', async () => {
  /** @type {unknown} */
  const turbo = JSON.parse(await readFile(join(import.meta.dirname, '..', 'turbo.json'), 'utf8'));
  const list = /** @type {{ tasks?: { dev?: { passThroughEnv?: unknown } } }} */ (turbo).tasks?.dev
    ?.passThroughEnv;
  assert.ok(Array.isArray(list), 'turbo.json has no tasks.dev.passThroughEnv list');
  const passed = new Set(list);
  for (let slot = 0; slot < MAX_SLOTS; slot += 1) {
    for (const name of Object.keys(devAppEnv(slotPorts(slot), { moved: slot > 0 }))) {
      assert.ok(passed.has(name), `${name} is missing from tasks.dev.passThroughEnv`);
    }
  }
});

await test('gives each app its slot port', () => {
  assert.deepEqual(devAppEnv(slotPorts(1)), {
    PORT: String(slotPorts(1).api),
    API_URL: `http://127.0.0.1:${String(slotPorts(1).api)}`,
    STOREFRONT_PORT: String(slotPorts(1).storefront),
    ADMIN_PORT: String(slotPorts(1).admin),
    WORKER_PORT: String(slotPorts(1).worker),
  });
});

// #185 J14: on a moved slot, webhooks and payment returns must reach this checkout's apps.
await test('points the API’s own links at a moved slot, unless the shell sets them', () => {
  const ports = slotPorts(1);
  assert.deepEqual(devAppEnv(ports, { moved: true }), {
    ...devAppEnv(ports),
    PUBLIC_API_URL: `http://127.0.0.1:${String(ports.api)}`,
    STOREFRONT_URL: `http://127.0.0.1:${String(ports.storefront)}`,
    ADMIN_URL: `http://127.0.0.1:${String(ports.admin)}`,
  });
  const tunnel = devAppEnv(ports, {
    moved: true,
    shell: { PUBLIC_API_URL: 'https://example.trycloudflare.com' },
  });
  assert.equal(tunnel.PUBLIC_API_URL, undefined);
  assert.equal(tunnel.STOREFRONT_URL, `http://127.0.0.1:${String(ports.storefront)}`);
  // On the first slot .env's values (a tunnel, say) are left alone.
  assert.equal(devAppEnv(slotPorts(0)).PUBLIC_API_URL, undefined);
});
