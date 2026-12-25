import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { removeContainers, startContainers, startStorage } from './containers.ts';
import { answers, start, waitFor } from './processes.ts';
import { seed } from './seed.ts';
import {
  ADMIN,
  ADMIN_CONTAINERS,
  ADMIN_ENV,
  ADMIN_STOREFRONT_ENV,
  adminApiEnv,
  API,
  apiEnv,
  CONTAINERS,
  E2E_API_ENV,
  FAKE_LIQPAY,
  FAKE_MONOBANK,
  FAKE_CLAUDE,
  FAKE_GITHUB,
  FAKE_NOVA_POSHTA,
  MAILPIT,
  PORTS,
  REPO,
  STACK_DIR,
  STATE_FILE,
  STOREFRONT,
  STOREFRONT_ENV,
} from './stack-config.ts';
import type { StackState } from './stack-config.ts';

/**
 * A fresh copy of an app's standalone build, in the stack's own folder. The server writes the
 * pages it renders (ISR) and the API answers it caches into its build folder, and a reused build
 * would show the last run's products, with ids this database has never seen.
 */
function freshBuild(app: 'storefront' | 'admin'): string {
  const source = join(REPO, 'apps', app);
  const copy = join(STACK_DIR, `${app}-build`);
  rmSync(copy, { recursive: true, force: true });
  cpSync(join(source, '.next', 'standalone'), copy, { recursive: true, verbatimSymlinks: true });
  const built = join(copy, 'apps', app);
  // It serves the static files from next to it, as the Docker image does.
  cpSync(join(source, '.next', 'static'), join(built, '.next', 'static'), { recursive: true });
  const publicDir = join(source, 'public');
  if (existsSync(publicDir)) cpSync(publicDir, join(built, 'public'), { recursive: true });
  return built;
}

/**
 * Starts the stack the tests run against (#342): Postgres, Redis and Mailpit containers with
 * fresh data, the built API, worker and fake payment providers, and the storefront's production
 * build; then the test data. Nothing of the developer's (`.env`, databases, ports) is used.
 *
 * `withAdmin` (#542) adds the admin, storage for its photos, and a fake Nova Poshta.
 */
export async function startStack({ withAdmin }: { withAdmin: boolean }): Promise<void> {
  const api = join(REPO, 'apps', 'api', 'dist');
  const server = (app: string) =>
    join(REPO, 'apps', app, '.next', 'standalone', 'apps', app, 'server.js');
  for (const [built, what] of [
    [join(api, 'main.js'), '@shop/api'],
    [server('storefront'), '@shop/storefront'],
    ...(withAdmin ? [[server('admin'), '@shop/admin'] as const] : []),
  ] as const) {
    if (!existsSync(built))
      throw new Error(`Build ${what} first (pnpm e2e and pnpm e2e:admin do).`);
  }

  // Throwaway credentials for this run's containers, never written down.
  const databasePassword = randomBytes(18).toString('base64url');
  const storageKeys = {
    accessKeyId: randomBytes(12).toString('hex'),
    secretAccessKey: randomBytes(24).toString('hex'),
  };
  const apiSettings = {
    ...apiEnv(databasePassword),
    ...E2E_API_ENV,
    ...(withAdmin && adminApiEnv(storageKeys)),
  };
  // All of them, so neither kind of run trips over what the other left behind.
  removeContainers(ADMIN_CONTAINERS);
  await startContainers(CONTAINERS, PORTS, databasePassword);
  if (withAdmin) await startStorage(ADMIN_CONTAINERS.storage, PORTS.storage, storageKeys);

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

  const storefront = freshBuild('storefront');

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
    ...[PORTS.fakePayments, PORTS.fakeLiqpay].map((port) =>
      start(
        STACK_DIR,
        `fake payment provider ${String(port)}`,
        join(api, 'dev', 'fake-payment-providers.main.js'),
        { ...apiSettings, FAKE_PAYMENTS_PORT: String(port) },
        REPO,
      ),
    ),
    start(
      STACK_DIR,
      'storefront',
      join(storefront, 'server.js'),
      { ...STOREFRONT_ENV, ...(withAdmin && ADMIN_STOREFRONT_ENV) },
      storefront,
    ),
    ...(withAdmin ? startAdmin(api, apiSettings) : []),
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
  // Ready, not only alive: its queues run and its schedules are in Redis. That jobs do their work
  // is proven by the tests that wait for an email (#433 R4).
  await waitFor('worker', () => answers(`http://127.0.0.1:${String(PORTS.worker)}/health/ready`));
  await waitFor('fake monobank', () => answers(`${FAKE_MONOBANK}/`));
  await waitFor('fake LiqPay', () => answers(`${FAKE_LIQPAY}/`));
  await waitFor('Mailpit', () => answers(`${MAILPIT}/livez`));
  await waitFor('storefront', () => answers(`${STOREFRONT}/health/live`));
  if (withAdmin) {
    await waitFor('fake Nova Poshta', () => answers(`${FAKE_NOVA_POSHTA}/`));
    await waitFor('fake Claude', () => answers(`${FAKE_CLAUDE}/`));
    await waitFor('fake GitHub', () => answers(`${FAKE_GITHUB}/`));
    await waitFor('admin', () => answers(`${ADMIN}/health/live`));
  }

  const seeded = await seed(adminPassword);
  const state: StackState = { pids, ...seeded };
  writeFileSync(STATE_FILE, JSON.stringify(state));
}

function startAdmin(api: string, apiSettings: Record<string, string>): number[] {
  const admin = freshBuild('admin');
  const fake = join(api, 'dev', 'fake-nova-poshta.main.js');
  return [
    start(STACK_DIR, 'fake Nova Poshta', fake, apiSettings, REPO),
    start(STACK_DIR, 'fake Claude', join(api, 'dev', 'fake-claude.main.js'), apiSettings, REPO),
    start(STACK_DIR, 'fake GitHub', join(api, 'dev', 'fake-github.main.js'), apiSettings, REPO),
    start(STACK_DIR, 'admin', join(admin, 'server.js'), ADMIN_ENV, admin),
  ];
}

export default async function globalSetup(): Promise<void> {
  await startStack({ withAdmin: false });
}
