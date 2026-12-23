import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { answers, docker, start, waitFor } from './processes.js';
import { seed } from './seed.js';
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
} from './stack-config.js';
import type { StackState } from './stack-config.js';

/** The image Docker Compose pins for a service, so the tests run what development runs. */
function composeImage(prefix: string): string {
  const line = readFileSync(join(REPO, 'docker-compose.yml'), 'utf8')
    .split('\n')
    .find((entry) => entry.trim().startsWith(`image: ${prefix}:`));
  if (line === undefined) throw new Error(`No ${prefix} image in docker-compose.yml`);
  return line.trim().slice('image: '.length);
}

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
  for (const name of Object.values(CONTAINERS)) {
    try {
      docker(['rm', '-f', name]);
    } catch {
      // Not there: nothing to remove.
    }
  }
  docker([
    'run',
    '-d',
    '--rm',
    '--name',
    CONTAINERS.postgres,
    '-e',
    'POSTGRES_USER=shop',
    '-e',
    `POSTGRES_PASSWORD=${databasePassword}`,
    '-e',
    'POSTGRES_DB=shop',
    '-p',
    `127.0.0.1:${String(PORTS.postgres)}:5432`,
    composeImage('postgres'),
  ]);
  docker([
    'run',
    '-d',
    '--rm',
    '--name',
    CONTAINERS.redis,
    '-p',
    `127.0.0.1:${String(PORTS.redis)}:6379`,
    composeImage('redis'),
  ]);
  await waitFor('Postgres', () =>
    Promise.resolve().then(() => {
      docker([
        'exec',
        CONTAINERS.postgres,
        'pg_isready',
        '-U',
        'shop',
        '-d',
        'shop',
        '-h',
        '127.0.0.1',
      ]);
      return true;
    }),
  );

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
    start('api', join(api, 'main.js'), { ...apiSettings, PORT: String(PORTS.api) }, REPO),
    start(
      'worker',
      join(api, 'worker.js'),
      { ...apiSettings, PORT: String(PORTS.worker), WORKER_PORT: String(PORTS.worker) },
      REPO,
    ),
    start(
      'fake payment providers',
      join(api, 'dev', 'fake-payment-providers.main.js'),
      apiSettings,
      REPO,
    ),
    start('storefront', join(storefront, 'server.js'), STOREFRONT_ENV, storefront),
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
