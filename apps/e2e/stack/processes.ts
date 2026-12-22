import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';

import { STACK_DIR } from './stack-config.js';

/** Docker's CLI: on PATH, else Docker Desktop's on macOS. */
export function dockerBinary(): string {
  const desktop = '/Applications/Docker.app/Contents/Resources/bin/docker';
  try {
    execFileSync('docker', ['version', '--format', '{{.Server.Version}}'], { stdio: 'ignore' });
    return 'docker';
  } catch {
    if (existsSync(desktop)) return desktop;
    throw new Error('The end-to-end tests need Docker running (Postgres and Redis containers).');
  }
}

export function docker(args: string[], input?: string): string {
  return execFileSync(dockerBinary(), args, {
    encoding: 'utf8',
    input,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

/**
 * Starts a long-running Node process in its own process group. Its output goes to
 * `.stack/<name>.log`: inherited output would keep the test run's own output open.
 */
export function start(
  name: string,
  script: string,
  env: Record<string, string>,
  cwd: string,
): number {
  mkdirSync(STACK_DIR, { recursive: true });
  const log = openSync(join(STACK_DIR, `${name}.log`), 'w');
  const child = spawn(process.execPath, [script], {
    cwd,
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env },
    detached: true,
    stdio: ['ignore', log, log],
  });
  child.unref();
  if (child.pid === undefined) throw new Error(`${name} did not start`);
  return child.pid;
}

export async function waitFor(
  name: string,
  check: () => Promise<boolean>,
  seconds = 60,
): Promise<void> {
  const until = Date.now() + seconds * 1000;
  while (Date.now() < until) {
    // A check may throw or reject while the service starts: both mean "not yet".
    if (
      await Promise.resolve()
        .then(check)
        .catch(() => false)
    )
      return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`${name} was not ready after ${String(seconds)} s`);
}

export async function answers(url: string): Promise<boolean> {
  const response = await fetch(url);
  return response.status < 500;
}
