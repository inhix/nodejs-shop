import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { docker, waitFor } from './processes.ts';
import { REPO } from './stack-config.ts';
import type { StorageKeys } from './stack-config.ts';

/** The image Docker Compose pins for a service, so the tests run what development runs. */
function composeImage(prefix: string): string {
  const line = readFileSync(join(REPO, 'docker-compose.yml'), 'utf8')
    .split('\n')
    .find((entry) => entry.trim().startsWith(`image: ${prefix}:`));
  if (line === undefined) throw new Error(`No ${prefix} image in docker-compose.yml`);
  return line.trim().slice('image: '.length);
}

export interface Containers {
  readonly postgres: string;
  readonly redis: string;
  /** Catches the emails; the load tests send none. */
  readonly mailpit?: string;
  /** Photos; only the admin's tests upload any. */
  readonly storage?: string;
}

export function removeContainers(names: Containers): void {
  for (const name of Object.values(names) as string[]) {
    try {
      docker(['rm', '-f', name]);
    } catch {
      // Not there: nothing to remove.
    }
  }
}

/** Fresh Postgres, Redis and Mailpit containers, replacing those an earlier run left behind. */
export async function startContainers(
  names: Containers,
  ports: { readonly postgres: number; readonly redis: number; readonly mailpit?: number },
  databasePassword: string,
  postgresOptions: readonly string[] = [],
): Promise<void> {
  removeContainers(names);
  const run = (name: string, port: string, ...rest: string[]) =>
    docker(['run', '-d', '--rm', '--name', name, '-p', `127.0.0.1:${port}`, ...rest]);
  run(
    names.postgres,
    `${String(ports.postgres)}:5432`,
    ...['-e', 'POSTGRES_USER=shop', '-e', `POSTGRES_PASSWORD=${databasePassword}`],
    ...['-e', 'POSTGRES_DB=shop', composeImage('postgres'), ...postgresOptions],
  );
  run(names.redis, `${String(ports.redis)}:6379`, composeImage('redis'));
  if (names.mailpit !== undefined && ports.mailpit !== undefined) {
    run(names.mailpit, `${String(ports.mailpit)}:8025`, composeImage('axllent/mailpit'));
  }
  await waitFor('Postgres', () => {
    // Over TCP: on a fresh volume the image's init server answers only on the socket.
    docker(['exec', names.postgres, 'pg_isready', '-U', 'shop', '-d', 'shop', '-h', '127.0.0.1']);
    return Promise.resolve(true);
  });
}

/** SeaweedFS as docker-compose.yml starts it (ADR 0015); the first upload creates the bucket. */
export async function startStorage(name: string, port: number, keys: StorageKeys): Promise<void> {
  docker([
    ...['run', '-d', '--rm', '--name', name, '-p', `127.0.0.1:${String(port)}:8333`],
    ...['-v', `${join(REPO, 'docker', 'seaweedfs', 's3.json')}:/etc/seaweedfs/s3.json:ro`],
    ...['-e', `AWS_ACCESS_KEY_ID=${keys.accessKeyId}`],
    ...['-e', `AWS_SECRET_ACCESS_KEY=${keys.secretAccessKey}`],
    ...[composeImage('chrislusf/seaweedfs'), 'server', '-s3', '-dir=/data'],
    '-s3.config=/etc/seaweedfs/s3.json',
  ]);
  await waitFor('storage', async () => {
    return (await fetch(`http://127.0.0.1:${String(port)}/healthz`)).ok;
  });
}

/** Runs SQL in the Postgres container; the answer is one line per row, columns split by `|`. */
export function runSql(container: string, sql: string): string {
  return docker(
    [
      ...['exec', '-i', container, 'psql', '-q', '-A', '-t'],
      ...['-v', 'ON_ERROR_STOP=1', '-U', 'shop', '-d', 'shop'],
    ],
    sql,
  );
}
