// Releases a commit to staging on AWS, in the order of ADR 0042. Run by
// .github/workflows/release-staging.yml, which signs in and builds the images. Its logs are public.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { checkRuns, gitLines, missingChecks, readChanges } from './prepare-release.mjs';
import { isVersion, reasonsAgainstGoingBack } from './release-notes.mjs';

const ROOT = join(import.meta.dirname, '..');

/** The names in infra/: the cluster, the task definitions, the image repositories. */
const NAME = 'nodejs-shop-staging';
/** Which app's image each task runs. */
const TASKS = {
  api: 'api',
  worker: 'api',
  storefront: 'storefront',
  admin: 'admin',
  migration: 'api',
  operator: 'api',
};
export const APPS = ['api', 'storefront', 'admin'];
const SERVICES = /** @type {const} */ (['api', 'worker', 'storefront', 'admin']);

/** What AWS adds to a task definition and does not take back. */
const ADDED_BY_AWS = [
  'taskDefinitionArn',
  'revision',
  'status',
  'requiresAttributes',
  'compatibilities',
  'registeredAt',
  'registeredBy',
];

/**
 * @typedef {(typeof SERVICES)[number]} ServiceName
 * @typedef {(...args: string[]) => unknown} Aws the AWS command line; returns its JSON
 * @typedef {{ id: string, taskDefinition: string, rolloutState?: string, status: string }} Deployment
 * @typedef {object} Service
 * @property {string} serviceName
 * @property {string} taskDefinition
 * @property {number} desiredCount
 * @property {number} runningCount
 * @property {number} pendingCount
 * @property {Deployment[]} deployments
 * @property {{ key: string, value: string }[]} [tags]
 * @property {{ awsvpcConfiguration: { subnets: string[] } }} networkConfiguration
 * @typedef {{ image: string, environment?: { name: string, value: string }[] }} Container
 * @typedef {{ containerDefinitions: Container[] } & Record<string, unknown>} TaskDefinition
 */

/**
 * The commit to release: the newest on main, or the version or commit someone asked for.
 * @param {string} root a checkout of main
 * @param {string} asked
 */
export function chooseCommit(root, asked) {
  const [newest = ''] = gitLines(root, 'rev-parse', 'HEAD');
  if (asked === '') return newest;
  if (!isVersion(asked) && !/^[0-9a-f]{7,40}$/.test(asked)) {
    throw new Error('Give a version such as v1.4.0, or a commit.');
  }
  if (isVersion(asked) && gitLines(root, 'tag', '--list', asked).length === 0) {
    throw new Error(`There is no version ${asked}.`);
  }
  const start = isVersion(asked) ? gitLines(root, 'rev-list', '-1', asked)[0] : asked;
  // Only what main contains was reviewed and checked.
  const commit = gitLines(root, 'rev-list', 'HEAD').find((id) => id.startsWith(start ?? ' '));
  if (commit === undefined) throw new Error(`${asked} is not on main.`);
  return commit;
}

/**
 * Whether the release leaves the database as it is, because `commit` is older than what runs now.
 * Throws when staging cannot go back to it. The database may already have everything of main, so all
 * of main has to be safe, not only what runs.
 *
 * What runs already can be released again, to finish going back or for changed settings. The
 * database has all it needs, and perhaps more: migrating with the older files would fail (#686 A2).
 * @param {string} root a checkout of main
 * @param {string | undefined} running
 * @param {string} commit
 */
export function goesBack(root, running, commit) {
  if (running === undefined) return false;
  if (running === commit) {
    const change = ['diff', '--name-only', commit, 'HEAD', '--', 'apps/api/migrations'];
    return gitLines(root, ...change).length > 0;
  }
  if (!gitLines(root, 'rev-list', running).includes(commit)) return false;
  const versions = gitLines(root, 'tag', '--merged', 'HEAD', '--no-merged', commit).filter(
    isVersion,
  );
  if (versions.length > 1) {
    throw new Error(`Only one version back is possible; since then came ${versions.join(', ')}.`);
  }
  const reasons = reasonsAgainstGoingBack(readChanges(root, commit, 'HEAD'));
  if (reasons.length > 0) {
    throw new Error(`Going back is not safe, it needs a new release:\n- ${reasons.join('\n- ')}`);
  }
  return true;
}

/** @param {Aws} aws */
export function stagingIsOn(aws) {
  const { clusters } = /** @type {{ clusters: { status: string }[] }} */ (
    aws('ecs', 'describe-clusters', '--clusters', NAME)
  );
  return clusters.some(({ status }) => status === 'ACTIVE');
}

/**
 * The commit whose API runs now, from its image's tag.
 * @param {Aws} aws
 */
export function runningCommit(aws) {
  const { api } = services(aws, ['api']);
  if (api === undefined || api.desiredCount === 0) return undefined;
  const tag = taskDefinition(aws, api.taskDefinition).containerDefinitions[0]?.image.split(':')[1];
  return tag !== undefined && /^[0-9a-f]{40}$/.test(tag) ? tag : undefined;
}

/**
 * The apps without an image for this commit. A tag always means the same image, so one that is there
 * is not built again.
 * @param {Aws} aws
 * @param {string} commit
 */
export function missingImages(aws, commit) {
  return APPS.filter((app) => {
    try {
      const place = ['--repository-name', `${NAME}/${app}`];
      aws('ecr', 'describe-images', ...place, '--image-ids', `imageTag=${commit}`);
      return false;
    } catch (error) {
      if (String(error).includes('ImageNotFoundException')) return true;
      throw error;
    }
  });
}

/**
 * @param {Aws} aws
 * @param {{ commit: string, back: boolean, log: (text: string) => void, pause?: () => void }} release
 */
export function release(aws, { commit, back, log, pause = fifteenSeconds }) {
  const before = services(aws, SERVICES);
  const oldWorker = before.worker;
  if (oldWorker === undefined) throw new Error('Staging has no worker: apply infra/staging again.');

  // First, because it changes nothing that runs. When going back, the migration keeps the newer image.
  /** @type {Record<string, string>} */
  const versions = {};
  for (const [task, app] of Object.entries(TASKS)) {
    if (back && task === 'migration') continue;
    versions[task] = register(aws, `${NAME}-${task}`, app, commit);
  }
  log('Prepared the new version of every program.');

  update(aws, 'worker', oldWorker.taskDefinition, 0);
  if (!until(pause, () => workerHasStopped(aws))) {
    restartWorker(aws, oldWorker, log);
    throw new Error('The worker did not stop.');
  }
  log('Stopped the worker.');

  /** @param {ServiceName[]} names */
  const deploy = (names) => {
    for (const name of names) {
      const copies = before[name]?.tags?.find(({ key }) => key === 'Copies')?.value;
      update(aws, name, versions[name] ?? '', Number(copies ?? 1));
    }
    /** @type {Partial<Record<ServiceName, Service>>} */
    let now = {};
    until(pause, () => {
      now = services(aws, names);
      return names.every((name) => hasSettled(now[name], before[name]));
    });
    const failed = names.filter((name) => !runs(now[name], versions[name]));
    if (failed.length > 0) {
      throw new Error(
        names.includes('worker')
          ? 'The new worker does not start. There is none now: emails, receipts and other jobs wait.'
          : `Not healthy: ${failed.join(', ')}. AWS returns to the version before, if there was one.`,
      );
    }
    log(`Started ${names.join(' and ')}.`);
  };

  try {
    // The sites need an API that is as new as they are, so it is the first to go forward and the last
    // to go back.
    if (back) {
      deploy(['storefront', 'admin']);
    } else {
      migrate(aws, versions.migration ?? '', oldWorker);
      log('Updated the database.');
    }
    deploy(['api']);
  } catch (error) {
    restartWorker(aws, oldWorker, log);
    throw error;
  }
  deploy(['worker']);
  if (!back) deploy(['storefront', 'admin']);
}

/**
 * A new version of a task, made from the newest one: Terraform puts changed settings there.
 * @param {Aws} aws
 * @param {string} family
 * @param {string} app
 * @param {string} commit
 */
function register(aws, family, app, commit) {
  const input = Object.fromEntries(
    Object.entries(taskDefinition(aws, family)).filter(([key]) => !ADDED_BY_AWS.includes(key)),
  );
  const containers = /** @type {Container[]} */ (input.containerDefinitions);
  const repository = containers[0]?.image.split(':')[0] ?? '';
  if (!repository.endsWith(`/${NAME}/${app}`)) throw new Error(`${family} has another image.`);
  input.containerDefinitions = containers.map((container) => ({
    ...container,
    image: `${repository}:${commit}`,
    // Error reports say which version they come from (ADR 0046).
    environment: [
      ...(container.environment ?? []).filter(({ name }) => name !== 'SHOP_VERSION'),
      { name: 'SHOP_VERSION', value: commit },
    ],
  }));
  const answer = /** @type {{ taskDefinition: { taskDefinitionArn: string } }} */ (
    aws('ecs', 'register-task-definition', '--cli-input-json', JSON.stringify(input))
  );
  return answer.taskDefinition.taskDefinitionArn;
}

/**
 * Migrates, then makes the limited user the API and the worker sign in with. Both are safe to repeat.
 * @param {Aws} aws
 * @param {string} version
 * @param {Service} worker
 */
function migrate(aws, version, worker) {
  const { clusters } = /** @type {{ clusters: { tags?: { key: string, value: string }[] }[] }} */ (
    aws('ecs', 'describe-clusters', '--clusters', NAME, '--include', 'TAGS')
  );
  const group = clusters[0]?.tags?.find(({ key }) => key === 'MigrationSecurityGroup')?.value;
  if (group === undefined) throw new Error('The cluster does not name the migration’s network.');
  const network = {
    awsvpcConfiguration: {
      subnets: worker.networkConfiguration.awsvpcConfiguration.subnets,
      securityGroups: [group],
      assignPublicIp: 'DISABLED',
    },
  };
  for (const script of ['migrate.js', 'setup-app-user.js']) {
    const command = ['node', `dist/database/${script}`];
    const started = /** @type {{ tasks: { taskArn: string }[] }} */ (
      aws(
        ...['ecs', 'run-task', '--cluster', NAME, '--task-definition', version],
        ...['--launch-type', 'FARGATE', '--network-configuration', JSON.stringify(network)],
        ...[
          '--overrides',
          JSON.stringify({ containerOverrides: [{ name: 'migration', command }] }),
        ],
      )
    );
    const task = started.tasks[0]?.taskArn;
    if (task === undefined) throw new Error(`AWS did not start ${script}.`);
    const which = ['--cluster', NAME, '--tasks', task];
    wait(aws, 'tasks-stopped', which);
    const { tasks } = /** @type {{ tasks: { containers: { exitCode?: number }[] }[] }} */ (
      aws('ecs', 'describe-tasks', ...which)
    );
    // No exit code: it is still running, or never started.
    if (tasks[0]?.containers[0]?.exitCode !== 0) {
      throw new Error(`${script} failed. Its log on AWS: /${NAME}/migration`);
    }
  }
}

/**
 * @param {Aws} aws
 * @param {Service} old
 * @param {(text: string) => void} log
 */
function restartWorker(aws, old, log) {
  if (old.desiredCount === 0) return;
  update(aws, 'worker', old.taskDefinition, old.desiredCount);
  log('Started the worker that ran before again.');
}

/**
 * @param {Aws} aws
 * @param {readonly ServiceName[]} names
 * @returns {Partial<Record<ServiceName, Service>>}
 */
function services(aws, names) {
  const answer = /** @type {{ services: Service[] }} */ (
    aws('ecs', 'describe-services', '--cluster', NAME, '--services', ...names, '--include', 'TAGS')
  );
  return Object.fromEntries(answer.services.map((service) => [service.serviceName, service]));
}

/**
 * Whether AWS is done with the new version: it runs, it failed, or AWS went back. Not the same as all
 * copies running: AWS counts those before their health checks, and its own `wait services-stable` goes
 * by that count alone (#686 A1).
 * @param {Service | undefined} service
 * @param {Service | undefined} before the service before the update: its deployment says nothing yet
 */
function hasSettled(service, before) {
  const [deployment, ...others] = service?.deployments ?? [];
  return (
    others.length === 0 &&
    deployment !== undefined &&
    deployment.id !== before?.deployments[0]?.id &&
    ['COMPLETED', 'FAILED'].includes(deployment.rolloutState ?? '')
  );
}

/**
 * Whether no program of the worker is left. The service's own count leaves out those that are still
 * finishing their jobs, for up to two minutes (#686 A3).
 * @param {Aws} aws
 */
function workerHasStopped(aws) {
  const { worker } = services(aws, ['worker']);
  if (worker === undefined || worker.runningCount + worker.pendingCount > 0) return false;
  const tasks = ['RUNNING', 'STOPPED'].flatMap((wanted) => {
    const { taskArns } = /** @type {{ taskArns: string[] }} */ (
      aws(
        ...['ecs', 'list-tasks', '--cluster', NAME, '--service-name', 'worker'],
        ...['--desired-status', wanted],
      )
    );
    return taskArns;
  });
  // AWS describes a hundred at once; more are only there when a worker kept failing to start.
  for (let from = 0; from < tasks.length; from += 100) {
    const answer = /** @type {{ tasks: { lastStatus: string }[] }} */ (
      aws('ecs', 'describe-tasks', '--cluster', NAME, '--tasks', ...tasks.slice(from, from + 100))
    );
    if (answer.tasks.some(({ lastStatus }) => lastStatus !== 'STOPPED')) return false;
  }
  return true;
}

/** Eighty times fifteen seconds: twenty minutes, as going back by itself can take AWS that long. */
const MAX_LOOKS = 80;

/**
 * Looks again and again. False when time ran out.
 * @param {() => void} pause
 * @param {() => boolean} isDone
 */
function until(pause, isDone) {
  for (let look = 1; look <= MAX_LOOKS; look += 1) {
    if (isDone()) return true;
    pause();
  }
  return false;
}

function fifteenSeconds() {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15_000);
}

/**
 * After a failed start AWS goes back by itself and the service is stable again, on the old version.
 * @param {Service | undefined} service
 * @param {string | undefined} version
 */
function runs(service, version) {
  const [deployment, ...others] = service?.deployments ?? [];
  return (
    service !== undefined &&
    others.length === 0 &&
    deployment?.taskDefinition === version &&
    deployment?.rolloutState === 'COMPLETED' &&
    service.runningCount === service.desiredCount
  );
}

/**
 * @param {Aws} aws
 * @param {string} version
 */
function taskDefinition(aws, version) {
  const answer = /** @type {{ taskDefinition: TaskDefinition }} */ (
    aws('ecs', 'describe-task-definition', '--task-definition', version)
  );
  return answer.taskDefinition;
}

/**
 * @param {Aws} aws
 * @param {ServiceName} service
 * @param {string} version
 * @param {number} copies
 */
function update(aws, service, version, copies) {
  aws(
    ...['ecs', 'update-service', '--cluster', NAME, '--service', service],
    ...['--task-definition', version, '--desired-count', String(copies)],
  );
}

/**
 * AWS's command gives up after ten minutes, and a long migration can take more. Whoever calls this
 * looks at the result, so running out of time is no error here.
 * @param {Aws} aws
 * @param {string} state
 * @param {string[]} args
 */
function wait(aws, state, args) {
  for (const last of [false, true]) {
    try {
      aws('ecs', 'wait', state, ...args);
      return;
    } catch (error) {
      if (!String(error).includes('Max attempts exceeded')) throw error;
      if (last) return;
    }
  }
}

/**
 * The logs are public: no account number, and nothing that names a network.
 * @param {string} text
 */
export function withoutAccount(text) {
  return text.replaceAll(/\d{12}/g, '***').replaceAll(/\b(sg|subnet|vpc|eni)-[0-9a-f]+/g, '$1-***');
}

/** @type {Aws} */
function commandLine(...args) {
  try {
    const answer = execFileSync('aws', [...args, '--output', 'json'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 16 * 1024 * 1024,
    });
    return answer.trim() === '' ? undefined : JSON.parse(answer);
  } catch (error) {
    // Not the command itself: it can contain settings.
    const said = error instanceof Error && 'stderr' in error ? String(error.stderr).trim() : '';
    throw new Error(withoutAccount(`aws ${args.slice(0, 2).join(' ')} failed: ${said}`), {
      cause: error,
    });
  }
}

/** @param {string} text */
function log(text) {
  process.stdout.write(`${text}\n`);
  if (process.env.GITHUB_STEP_SUMMARY !== undefined) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n\n`);
  }
}

/** @param {Record<string, string>} values */
function output(values) {
  const file = process.env.GITHUB_OUTPUT;
  for (const [name, value] of Object.entries(values)) {
    if (file !== undefined) appendFileSync(file, `${name}=${value}\n`);
  }
}

function main() {
  const step = process.argv[2];
  const commit = process.env.COMMIT ?? '';
  if (step === 'choose') {
    const asked = process.env.ASKED ?? '';
    const chosen = chooseCommit(ROOT, asked);
    const missing = missingChecks(checkRuns(process.env.GITHUB_REPOSITORY ?? '', chosen));
    if (missing.length > 0) {
      const text = `${chosen.slice(0, 8)} is not ready:\n- ${missing.join('\n- ')}`;
      // After a merge this runs once per finished workflow; the last one finds all of them passed.
      if (process.env.GITHUB_EVENT_NAME === 'workflow_dispatch') throw new Error(text);
      log(text);
    }
    output({ commit: chosen, ready: String(missing.length === 0) });
  } else if (step === 'look') {
    let on = stagingIsOn(commandLine);
    if (!on) log('Staging is off, so nothing is released.');
    const running = on ? runningCommit(commandLine) : undefined;
    // Two workflows can finish together and both find everything passed. By hand it is a repeat.
    if (running === commit && process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch') {
      log(`Staging runs ${commit.slice(0, 8)} already.`);
      on = false;
    }
    const back = on && goesBack(ROOT, running, commit);
    const missing = on ? missingImages(commandLine, commit) : [];
    output({ on: String(on), back: String(back), missing: JSON.stringify(missing) });
  } else if (step === 'release') {
    release(commandLine, { commit, back: process.env.BACK === 'true', log });
    log(`Staging runs ${commit.slice(0, 8)}.`);
  } else {
    throw new Error('Say which step: choose, look or release.');
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    log(withoutAccount(error instanceof Error ? error.message : String(error)));
    process.exitCode = 1;
  }
}
