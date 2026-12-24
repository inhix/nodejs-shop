import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { startContainers } from './containers.ts';
import { answers, start, waitFor } from './processes.ts';
import { seed } from './seed.ts';
import {
  API,
  apiEnv,
  CONTAINERS,
  PORTS,
  REPO,
  STACK_DIR,
  STATE_FILE,
  STOREFRONT,
  STOREFRONT_ENV,
} from './stack-config.ts';
import type { StackState } from './stack-config.ts';

/**
 * Starts the stack the tests run against (#342): Postgres and Redis containers with fresh
 * data, the built API, worker and fake payment providers, and the storefront's production
 * build; then the test data. Nothing of the developer's (`.env`, databases, ports) is used.
 */
export default async function globalSetup(): Promise<void> {
  const api = join(REPO, 'apps', 'api', 'dist');
  const standalone = join(REPO, 'apps', 'storefront', '.next', 'standalone', 'apps', 'storefront');
  for (const [built, what] of [
    [join(api, 'main.js'), '@shop/api'],
    [join(standalone, 'server.js'), '@shop/storefront'],
  ] as const) {
    if (!existsSync(built)) throw new Error(`Build ${what} first (pnpm e2e does).`);
  }

  // Throwaway credentials for this run's containers, never written down.
  const databasePassword = randomBytes(18).toString('base64url');
  const apiSettings = apiEnv(databasePassword);
  await startContainers(CONTAINERS, PORTS, databasePassword);

  const env = { ...apiSettings, PATH: process.env.PATH ?? '' };
  execFileSync(process.execPath, [join(api, 'database', 'migrate.js')], { env, stdio: 'inherit' });
  // A throwaway staff account; its password lives only in this process.
  const adminPassword = randomBytes(24).toString('base64url');
  execFileSync(
    process.execPath,
    [
      join(api, 'users', 'create-admin.js'),
      '--email',
      'e2e-admin@shop.example',
      '--first-name',
      'Тест',
      '--last-name',
      'Адмін',
      '--password-stdin',
    ],
    { env, input: adminPassword, stdio: ['pipe', 'ignore', 'inherit'] },
  );

  // A fresh copy of the standalone build every run, in the stack's own folder: the server
  // writes the pages it renders (ISR) and the API answers it caches into its build folder, and
  // a reused build would show the last run's products, with ids this database has never seen.
  const builtStandalone = join(REPO, 'apps', 'storefront', '.next', 'standalone');
  const copy = join(STACK_DIR, 'storefront-build');
  rmSync(copy, { recursive: true, force: true });
  cpSync(builtStandalone, copy, { recursive: true, verbatimSymlinks: true });
  const storefront = join(copy, 'apps', 'storefront');
  // It serves the static files from next to it, as the Docker image does.
  cpSync(join(REPO, 'apps', 'storefront', '.next', 'static'), join(storefront, '.next', 'static'), {
    recursive: true,
  });
  const publicDir = join(REPO, 'apps', 'storefront', 'public');
  if (existsSync(publicDir)) cpSync(publicDir, join(storefront, 'public'), { recursive: true });

  const pids = [
    start(
      STACK_DIR,
      'api',
      join(api, 'main.js'),
      { ...apiSettings, PORT: String(PORTS.api) },
      REPO,
    ),
    start(
      STACK_DIR,
      'worker',
      join(api, 'worker.js'),
      { ...apiSettings, PORT: String(PORTS.worker), WORKER_PORT: String(PORTS.worker) },
      REPO,
    ),
    start(
      STACK_DIR,
      'fake payment providers',
      join(api, 'dev', 'fake-payment-providers.main.js'),
      apiSettings,
      REPO,
    ),
    start(STACK_DIR, 'storefront', join(storefront, 'server.js'), STOREFRONT_ENV, storefront),
  ];
  mkdirSync(dirname(STATE_FILE), { recursive: true });
  // Written now, so the teardown stops them even if a step below fails.
  writeFileSync(
    STATE_FILE,
    JSON.stringify({
      pids,
      adminToken: '',
      products: { sneakers: '', hat: '', hatVariant: '', fabric: '' },
    }),
  );

  await waitFor('API', () => answers(`${API}/health/live`));
  await waitFor('worker', () => answers(`http://127.0.0.1:${String(PORTS.worker)}/health/live`));
  await waitFor('fake payment providers', () =>
    answers(`http://127.0.0.1:${String(PORTS.fakePayments)}/`),
  );
  await waitFor('storefront', () => answers(`${STOREFRONT}/health/live`));

  const seeded = await seed(adminPassword);
  const state: StackState = { pids, ...seeded };
  writeFileSync(STATE_FILE, JSON.stringify(state));
}
