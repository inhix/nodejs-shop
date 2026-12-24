/**
 * `pnpm load [scenario...]` (load/README.md, #490): starts a shop of its own with 20,000 products,
 * lets k6 play customers, and writes `.load/report.md`. Its own ports, containers and data, so
 * neither the developer's shop nor the end-to-end tests notice.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { removeContainers, runSql, startContainers } from '../stack/containers.ts';
import { answers, dockerBinary, start, stop, waitFor } from '../stack/processes.ts';
import { apiEnv, REPO } from '../stack/stack-config.ts';
import { report } from './report.ts';
import type { Measured, SlowQuery, Summary } from './report.ts';
import { LAST_ITEM_VARIANT_ID, PICKUP_POINT_ID, SEED_SQL } from './seed.ts';

const K6_IMAGE = 'grafana/k6:2.4.0';
const PORTS = { postgres: 54632, redis: 54679, api: 4300, worker: 4303, fakePayments: 4319 };
const CONTAINERS = { postgres: 'shop-load-postgres', redis: 'shop-load-redis' };
const OUT = join(import.meta.dirname, '..', '.load');

/** How many customers at once, and for how long each scenario runs after its 10 s start. */
const CUSTOMERS = process.env.LOAD_CUSTOMERS ?? '100';
const SECONDS = process.env.LOAD_SECONDS ?? '60';

/** Script and flow of each scenario; `mixed` is the one the targets are about. */
const SCENARIOS: Readonly<Record<string, { script: string; flow?: string }>> = {
  mixed: { script: 'customers.js', flow: 'mixed' },
  browse: { script: 'customers.js', flow: 'browse' },
  suggest: { script: 'customers.js', flow: 'suggest' },
  cart: { script: 'customers.js', flow: 'cart' },
  checkout: { script: 'customers.js', flow: 'checkout' },
  'last-item': { script: 'last-item.js' },
  'shared-ip': { script: 'shared-ip.js' },
};

/** The API listens on this computer's loopback, which Docker Desktop reaches by its own name. */
const linux = process.platform === 'linux';
const apiFromK6 = `http://${linux ? '127.0.0.1' : 'host.docker.internal'}:${String(PORTS.api)}`;

function runK6(name: string, { script, flow = '' }: { script: string; flow?: string }): Summary {
  const settings = {
    API_URL: apiFromK6,
    CUSTOMERS,
    SECONDS,
    FLOW: flow,
    PICKUP_POINT_ID,
    LAST_ITEM_VARIANT_ID,
    RESULT_FILE: `/out/${name}.json`,
  };
  const { status } = spawnSync(
    dockerBinary(),
    [
      ...['run', '--rm', ...(linux ? ['--network', 'host'] : [])],
      // As this user, so the result file is theirs; k6 needs no home of its own.
      ...['--user', `${String(process.getuid?.() ?? 0)}:${String(process.getgid?.() ?? 0)}`],
      ...['-v', `${join(import.meta.dirname, 'k6')}:/scripts:ro`, '-v', `${OUT}:/out`],
      ...Object.entries(settings).flatMap(([key, value]) => ['-e', `${key}=${value}`]),
      ...[K6_IMAGE, 'run', '--quiet', '--no-usage-report', `/scripts/${script}`],
    ],
    { stdio: 'inherit' },
  );
  // 99: it ran, and missed a target. Anything else means there is nothing to report.
  if (status !== 0 && status !== 99) throw new Error(`k6 failed on ${name}: ${String(status)}`);
  return JSON.parse(readFileSync(join(OUT, `${name}.json`), 'utf8')) as Summary;
}

/** The queries that took the most database time since the last reset (pg_stat_statements). */
function slowQueries(): SlowQuery[] {
  const rows = runSql(
    CONTAINERS.postgres,
    `SELECT json_agg(q) FROM (
       SELECT calls, round(mean_exec_time::numeric, 1) AS "meanMs", round(max_exec_time::numeric) AS "maxMs",
         round((100 * total_exec_time / sum(total_exec_time) OVER ())::numeric) AS share,
         CASE WHEN length(text) > 200 THEN left(text, 60) || ' … ' || right(text, 140) ELSE text END AS query
       FROM pg_stat_statements, regexp_replace(query, '\\s+', ' ', 'g') AS text
       ORDER BY total_exec_time DESC LIMIT 5) q;`,
  );
  return JSON.parse(rows) as SlowQuery[];
}

/** What the customers choose from: every category with products, and products from all of them. */
function catalog(): string {
  return runSql(
    CONTAINERS.postgres,
    `SELECT json_build_object(
       'categories', (SELECT json_agg(slug) FROM categories),
       'products', (SELECT json_agg(slug) FROM products WHERE status = 'active' AND id IN
         (SELECT product_id FROM (SELECT product_id, row_number() OVER (ORDER BY id) AS n
           FROM product_variants) v WHERE n % 81 = 0)));`,
  );
}

async function main(): Promise<boolean> {
  const names = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(SCENARIOS);
  const chosen = names.map((name) => {
    const scenario = SCENARIOS[name];
    if (scenario === undefined)
      throw new Error(`No scenario ${name}. There are: ${Object.keys(SCENARIOS).join(', ')}`);
    return { name, scenario };
  });
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  // Throwaway password for this run's database, never written down.
  const password = randomBytes(18).toString('base64url');
  const settings = {
    ...apiEnv(password, PORTS),
    // k6 says which address each customer has, as the storefront will (ADR 0014).
    TRUST_PROXY: '127.0.0.1',
  };
  const api = join(REPO, 'apps', 'api', 'dist');
  const pids: number[] = [];
  try {
    console.log('Starting the test shop…');
    await startContainers(CONTAINERS, PORTS, password, [
      ...['-c', 'shared_preload_libraries=pg_stat_statements'],
    ]);
    execFileSync(process.execPath, [join(api, 'database', 'migrate.js')], {
      env: { ...settings, PATH: process.env.PATH ?? '' },
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    console.log('Filling it with 20,000 products and 20,000 past orders…');
    runSql(CONTAINERS.postgres, `CREATE EXTENSION pg_stat_statements;${SEED_SQL}`);
    writeFileSync(join(OUT, 'catalog.json'), catalog());
    const service = (name: string, script: string, port: number) =>
      start(OUT, name, join(api, script), { ...settings, PORT: String(port) }, REPO);
    pids.push(service('api', 'main.js', PORTS.api));
    pids.push(
      start(
        OUT,
        'worker',
        join(api, 'worker.js'),
        { ...settings, WORKER_PORT: String(PORTS.worker) },
        REPO,
      ),
    );
    pids.push(
      service(
        'fake payment providers',
        join('dev', 'fake-payment-providers.main.js'),
        PORTS.fakePayments,
      ),
    );
    await waitFor('API', () => answers(`http://127.0.0.1:${String(PORTS.api)}/health/ready`));
    await waitFor('fake payment providers', () =>
      answers(`http://127.0.0.1:${String(PORTS.fakePayments)}/`),
    );

    const measured: Measured[] = [];
    for (const { name, scenario } of chosen) {
      console.log(`Scenario ${name}…`);
      runSql(CONTAINERS.postgres, 'SELECT pg_stat_statements_reset();');
      measured.push({ name, summary: runK6(name, scenario), queries: slowQueries() });
    }
    const text = report(measured, { customers: CUSTOMERS, seconds: SECONDS });
    writeFileSync(join(OUT, 'report.md'), text);
    console.log(`\n${text}\nWritten to apps/e2e/.load/report.md`);
    return !text.includes('missed');
  } finally {
    if (process.env.LOAD_KEEP_STACK === '1') {
      console.log(
        `Left running: stop processes ${pids.join(', ')} and the shop-load-* containers.`,
      );
    } else {
      await stop(pids);
      removeContainers(CONTAINERS);
    }
  }
}

process.exitCode = (await main()) ? 0 : 1;
