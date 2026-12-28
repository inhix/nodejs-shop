import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  chooseCommit,
  goesBack,
  missingImages,
  release,
  runningCommit,
  stagingIsOn,
  withoutAccount,
} from './release-staging.mjs';

const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);
const ACCOUNT = '123456789012';
const IMAGE = `${ACCOUNT}.dkr.ecr.eu-central-1.amazonaws.com/nodejs-shop-staging`;
const APP_OF = /** @type {Record<string, string>} */ ({
  worker: 'api',
  migration: 'api',
  operator: 'api',
});

/**
 * @param {string} text
 * @returns {unknown}
 */
const parse = (text) => JSON.parse(text);

/**
 * A stand-in for the AWS command line with staging's state. `unhealthy` programs never start in the
 * new version, and AWS goes back; `failing` names the one-off command that ends with an error.
 *
 * Time passes with `pause`. As on AWS, a new copy counts as running two looks before its health checks
 * are done, a stopping worker counts as gone while it still finishes its jobs, and the first answer after
 * an update can be the old one.
 * @param {{ copies?: number, unhealthy?: string[], failing?: string, stuckWorker?: boolean }} [options]
 */
function fakeAws({ copies = 1, unhealthy = [], failing, stuckWorker = false } = {}) {
  let time = 0;
  let workerStopsAt = Infinity;
  const pause = () => {
    time += 1;
  };
  /** @type {string[]} what changed, in order */
  const did = [];
  /** @type {Record<string, { version: string, image: string, extra: string }[]>} */
  const families = {};
  for (const task of ['api', 'worker', 'storefront', 'admin', 'migration', 'operator']) {
    const app = APP_OF[task] ?? task;
    families[task] = [
      { version: `${task}:1`, image: `${IMAGE}/${app}:${OLD}`, extra: 'old settings' },
      // Terraform put changed settings here after the last release.
      { version: `${task}:2`, image: `${IMAGE}/${app}:set-by-the-release`, extra: 'new settings' },
    ];
  }
  const state = Object.fromEntries(
    ['api', 'worker', 'storefront', 'admin'].map((name) => [
      name,
      { id: `${name}-0`, version: `${name}:1`, copies, failed: false, settledAt: 0, seenAt: 0 },
    ]),
  );
  /** @type {typeof state} */
  const before = {};
  let task = '';

  /** @param {string[]} args */
  const aws = (...args) => {
    /** @param {string} name */
    const option = (name) => args[args.indexOf(name) + 1] ?? '';
    switch (args.slice(0, 2).join(' ')) {
      case 'ecs describe-clusters':
        return {
          clusters: [
            { status: 'ACTIVE', tags: [{ key: 'MigrationSecurityGroup', value: 'sg-m' }] },
          ],
        };
      case 'ecs describe-services': {
        const names = args.slice(args.indexOf('--services') + 1, args.indexOf('--include'));
        return {
          services: names.map((name) => {
            const old = before[name];
            const now = (time < (state[name]?.seenAt ?? 0) ? old : state[name]) ?? {
              id: '',
              version: '',
              copies: 0,
              failed: false,
              settledAt: 0,
            };
            const settled = time >= now.settledAt;
            const running = settled && now.failed ? 0 : now.copies;
            return {
              serviceName: name,
              taskDefinition: now.version,
              desiredCount: now.copies,
              runningCount: running,
              pendingCount: 0,
              deployments: [
                {
                  id: now.id,
                  status: 'PRIMARY',
                  taskDefinition: now.version,
                  rolloutState: !settled ? 'IN_PROGRESS' : now.failed ? 'FAILED' : 'COMPLETED',
                },
              ],
              tags: [{ key: 'Copies', value: name === 'worker' ? '1' : '2' }],
              networkConfiguration: { awsvpcConfiguration: { subnets: ['subnet-1'] } },
            };
          }),
        };
      }
      case 'ecs describe-task-definition': {
        const wanted = option('--task-definition');
        const [family = '', number] = wanted.replace('nodejs-shop-staging-', '').split(':');
        const all = families[family] ?? [];
        const found = number === undefined ? all.at(-1) : all.find((it) => it.version === wanted);
        return {
          taskDefinition: {
            family: `nodejs-shop-staging-${family}`,
            cpu: '512',
            containerDefinitions: [
              {
                name: family,
                image: found?.image,
                environment: [{ name: 'X', value: found?.extra }],
              },
            ],
            taskDefinitionArn: 'arn',
            revision: 2,
            status: 'ACTIVE',
            requiresAttributes: [],
            compatibilities: [],
            registeredAt: 'now',
            registeredBy: 'terraform',
          },
        };
      }
      case 'ecs register-task-definition': {
        const input =
          /** @type {{ family: string, containerDefinitions: { image: string, environment: { name: string, value: string }[] }[] }} */ (
            parse(option('--cli-input-json'))
          );
        assert.deepEqual(Object.keys(input).sort(), ['containerDefinitions', 'cpu', 'family']);
        const family = input.family.replace('nodejs-shop-staging-', '');
        const [container] = input.containerDefinitions;
        assert.ok(container);
        assert.deepEqual(container.environment, [
          { name: 'X', value: 'new settings' },
          { name: 'SHOP_VERSION', value: NEW },
        ]);
        assert.equal(container.image, `${IMAGE}/${APP_OF[family] ?? family}:${NEW}`);
        const version = `${family}:3`;
        families[family]?.push({ version, image: container.image, extra: 'new settings' });
        did.push(`prepare ${family}`);
        return { taskDefinition: { taskDefinitionArn: version } };
      }
      case 'ecs update-service': {
        const name = option('--service');
        const version = option('--task-definition');
        const count = Number(option('--desired-count'));
        did.push(`${name} ${version} x${String(count)}`);
        const started = !(version.endsWith(':3') && unhealthy.includes(name));
        // AWS takes every service but the worker back to its old version (infra/modules/services).
        const goesBackAlone = !started && name !== 'worker';
        const same = state[name]?.version === version;
        if (name === 'worker') workerStopsAt = count > 0 || stuckWorker ? Infinity : time + 2;
        const running = state[name];
        if (!same && running !== undefined) before[name] = running;
        state[name] = {
          seenAt: same ? 0 : time + 1,
          // Another number of copies of the same version is no new deployment.
          id: same ? (state[name]?.id ?? '') : `${name}-${String(did.length)}`,
          version: goesBackAlone ? `${name}:1` : version,
          copies: count,
          failed: !started && name === 'worker',
          settledAt: same ? 0 : time + 2,
        };
        return {};
      }
      case 'ecs run-task': {
        const overrides = /** @type {{ containerOverrides: { command: string[] }[] }} */ (
          parse(option('--overrides'))
        );
        task = overrides.containerOverrides[0]?.command[1] ?? '';
        const network = /** @type {{ awsvpcConfiguration: { securityGroups: string[] } }} */ (
          parse(option('--network-configuration'))
        ).awsvpcConfiguration;
        assert.ok(time >= workerStopsAt, 'the old worker still runs');
        did.push(`run ${option('--task-definition')} ${task} in ${network.securityGroups.join()}`);
        return { tasks: [{ taskArn: 'task-1' }] };
      }
      case 'ecs list-tasks':
        assert.equal(option('--service-name'), 'worker');
        // Told to stop, so AWS no longer wants it to run.
        return { taskArns: option('--desired-status') === 'STOPPED' ? ['old-worker'] : [] };
      case 'ecs describe-tasks':
        if (option('--tasks') === 'old-worker') {
          return { tasks: [{ lastStatus: time >= workerStopsAt ? 'STOPPED' : 'STOPPING' }] };
        }
        return { tasks: [{ containers: [{ exitCode: task === failing ? 1 : 0 }] }] };
      case 'ecs wait':
        return undefined;
      case 'ecr describe-images':
        if (option('--repository-name').endsWith('/admin'))
          throw new Error('ImageNotFoundException');
        return {};
      default:
        throw new Error(`Unexpected: ${args.join(' ')}`);
    }
  };
  return { aws, did, state, pause };
}

const PREPARED = ['api', 'worker', 'storefront', 'admin', 'migration', 'operator'].map(
  (task) => `prepare ${task}`,
);
const MIGRATED = [
  'run migration:3 dist/database/migrate.js in sg-m',
  'run migration:3 dist/database/setup-app-user.js in sg-m',
];
const quiet = () => undefined;

await test('forward: worker stops, database, API, worker, sites', () => {
  const { aws, did, pause } = fakeAws();
  release(aws, { commit: NEW, back: false, log: quiet, pause });
  assert.deepEqual(did, [
    ...PREPARED,
    'worker worker:1 x0',
    ...MIGRATED,
    'api api:3 x2',
    'worker worker:3 x1',
    'storefront storefront:3 x2',
    'admin admin:3 x2',
  ]);
  assert.equal(runningCommit(aws), NEW);
});

await test('back: no migration, and the API follows the sites', () => {
  const { aws, did, pause } = fakeAws();
  release(aws, { commit: NEW, back: true, log: quiet, pause });
  assert.deepEqual(did, [
    ...PREPARED.filter((step) => step !== 'prepare migration'),
    'worker worker:1 x0',
    'storefront storefront:3 x2',
    'admin admin:3 x2',
    'api api:3 x2',
    'worker worker:3 x1',
  ]);
});

for (const failing of ['dist/database/migrate.js', 'dist/database/setup-app-user.js']) {
  await test(`the old worker starts again when ${failing} fails, and nothing else changes`, () => {
    const { aws, did, state, pause } = fakeAws({ failing });
    assert.throws(() => {
      release(aws, { commit: NEW, back: false, log: quiet, pause });
    }, /failed. Its log on AWS/);
    assert.equal(did.at(-1), 'worker worker:1 x1');
    assert.equal(state.api?.version, 'api:1');
  });
}

await test('an API that does not start stops the release, and the old worker runs again', () => {
  const { aws, did, pause } = fakeAws({ unhealthy: ['api'] });
  assert.throws(() => {
    release(aws, { commit: NEW, back: false, log: quiet, pause });
  }, /Not healthy: api/);
  assert.equal(did.at(-1), 'worker worker:1 x1');
  assert.ok(!did.some((step) => step.startsWith('storefront')));
});

await test('a worker that does not start is not replaced by the old one beside a new API', () => {
  const { aws, did, pause } = fakeAws({ unhealthy: ['worker'] });
  assert.throws(() => {
    release(aws, { commit: NEW, back: false, log: quiet, pause });
  }, /worker does not start/);
  assert.equal(did.at(-1), 'worker worker:3 x1');
});

await test('a site that does not start fails the release', () => {
  const { aws, pause } = fakeAws({ unhealthy: ['admin'] });
  assert.throws(() => {
    release(aws, { commit: NEW, back: false, log: quiet, pause });
  }, /Not healthy: admin/);
});

await test('the database waits until the old worker has stopped', () => {
  const { aws, did, pause } = fakeAws({ stuckWorker: true });
  assert.throws(() => {
    release(aws, { commit: NEW, back: false, log: quiet, pause });
  }, /worker did not stop/);
  assert.ok(!did.some((step) => step.startsWith('run')));
});

await test('the first release after turning staging on has no old worker to start again', () => {
  const { aws, did, pause } = fakeAws({ copies: 0, failing: 'dist/database/migrate.js' });
  assert.equal(runningCommit(aws), undefined);
  assert.throws(() => {
    release(aws, { commit: NEW, back: false, log: quiet, pause });
  }, /migrate.js failed/);
  assert.match(did.at(-1) ?? '', /^run/);
});

await test('looks at staging: on or off, and which images are missing', () => {
  const { aws } = fakeAws();
  assert.equal(stagingIsOn(aws), true);
  assert.equal(
    stagingIsOn(() => ({ clusters: [] })),
    false,
  );
  // AWS lists a deleted cluster for a while.
  assert.equal(
    stagingIsOn(() => ({ clusters: [{ status: 'INACTIVE' }] })),
    false,
  );
  assert.equal(runningCommit(aws), OLD);
  assert.deepEqual(missingImages(aws, NEW), ['admin']);
  assert.throws(
    () =>
      missingImages(() => {
        throw new Error('AccessDenied');
      }, NEW),
    /AccessDenied/,
  );
});

await test('shows no account number or network', () => {
  assert.equal(
    withoutAccount(`arn:aws:iam::${ACCOUNT}:role/x in sg-0a1b and subnet-99ff`),
    'arn:aws:iam::***:role/x in sg-*** and subnet-***',
  );
});

/** Commits: first (v1.0.0), second (v1.1.0), third, and one on another branch. */
function repository() {
  const root = mkdtempSync(join(tmpdir(), 'release-'));
  /** @param {string[]} args */
  const git = (...args) =>
    execFileSync(
      'git',
      [
        ...['-c', 'user.name=Test', '-c', 'user.email=test@shop.example'],
        ...['-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args],
      ],
      { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim();
  git('init', '--initial-branch=main');
  mkdirSync(join(root, 'apps/api/migrations'), { recursive: true });
  mkdirSync(join(root, 'apps/api/src'), { recursive: true });
  /**
   * @param {string} subject
   * @param {string} file
   * @param {string} content
   */
  const commit = (subject, file, content) => {
    writeFileSync(join(root, file), content);
    git('add', '--all');
    git('commit', '--message', subject);
    return git('rev-parse', 'HEAD');
  };
  const first = commit('feat(cart): one (#1)', 'a.txt', '1');
  git('tag', '--annotate', 'v1.0.0', '--message', 'one');
  const second = commit('feat(cart): two (#2)', 'a.txt', '2');
  git('tag', 'v1.1.0');
  const third = commit('fix(cart): three (#3)', 'a.txt', '3');
  git('checkout', '-q', '-b', 'other');
  const other = commit('fix(cart): elsewhere (#4)', 'b.txt', '4');
  git('checkout', '-q', 'main');
  return { root, git, commit, first, second, third, other };
}

await test('chooses the newest commit, a version, or a commit of main', () => {
  const { root, first, second, third, other } = repository();
  assert.equal(chooseCommit(root, ''), third);
  assert.equal(chooseCommit(root, 'v1.0.0'), first);
  assert.equal(chooseCommit(root, second.slice(0, 8)), second);
  assert.throws(() => chooseCommit(root, other), /not on main/);
  assert.throws(() => chooseCommit(root, 'v9.9.9'), /no version/);
  for (const bad of ['main', '--all', 'v1.0.0 --all', 'abc']) {
    assert.throws(() => chooseCommit(root, bad), /Give a version/);
  }
});

await test('goes back one version at most, and only when it is safe', () => {
  const { root, git, commit, first, second, third } = repository();
  assert.equal(goesBack(root, undefined, first), false); // staging was just turned on
  assert.equal(goesBack(root, second, third), false);
  assert.equal(goesBack(root, third, second), true);
  assert.equal(goesBack(root, third, first), true); // since then only v1.1.0
  git('tag', 'v1.1.1');
  assert.throws(() => goesBack(root, third, first), /Only one version back/);

  // Not released yet, but it may have been on staging: the database can already have it.
  commit(
    'feat(cart): four (#5)',
    'apps/api/migrations/0001_x.sql',
    'ALTER TABLE "carts" ALTER COLUMN "x" SET NOT NULL;',
  );
  assert.throws(() => goesBack(root, third, second), /Going back is not safe/);
});

await test('releases again what runs, and migrates only if the database cannot be newer (#686 A2)', () => {
  const { root, commit, second, third } = repository();
  assert.equal(goesBack(root, third, third), false);
  assert.equal(goesBack(root, second, second), false);
  const migration = 'ALTER TABLE "carts" ALTER COLUMN "x" SET NOT NULL;';
  const fourth = commit('feat(cart): four (#5)', 'apps/api/migrations/0001_x.sql', migration);
  // Unsafe to go back to, but it runs already.
  assert.equal(goesBack(root, third, third), true);
  assert.equal(goesBack(root, fourth, fourth), false);
});

await test('the first release starts every program from none', () => {
  const { aws, did, pause } = fakeAws({ copies: 0 });
  release(aws, { commit: NEW, back: false, log: quiet, pause });
  assert.deepEqual(did.slice(-4), [
    'api api:3 x2',
    'worker worker:3 x1',
    'storefront storefront:3 x2',
    'admin admin:3 x2',
  ]);
});
