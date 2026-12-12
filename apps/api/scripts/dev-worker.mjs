// `pnpm --filter @shop/api dev:worker` (also started by `pnpm dev`): the worker with reload.
//
// The API's `nest start --watch` already compiles all of src/ into dist/, worker.ts included. A
// second compiler writing the same dist/ would race it, so this only waits for dist/worker.js and
// runs it with Node's --watch, which restarts the worker whenever the compiled files change.
import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const ENTRY = join(import.meta.dirname, '..', 'dist', 'worker.js');
const WAIT_MS = 180_000;
const POLL_MS = 500;
/** The worker's health port when started on its own; `pnpm dev` passes the slot's port. */
const DEFAULT_PORT = '3003';

/**
 * Under `pnpm dev` (which sets WORKER_PORT) the API's compiler starts alongside and clears dist/
 * first, so a dist/worker.js from an earlier build is stale: wait for one written after this
 * script started (#185 J14). Run on its own, an existing build is what the user asked for.
 */
const startedByPnpmDev = process.env.WORKER_PORT !== undefined;
const startedAt = Date.now();

function ready() {
  const stats = statSync(ENTRY, { throwIfNoEntry: false });
  return stats !== undefined && (!startedByPnpmDev || stats.mtimeMs >= startedAt);
}

const deadline = startedAt + WAIT_MS;
while (!ready()) {
  if (Date.now() > deadline) {
    console.error(
      '[dev:worker] dist/worker.js did not appear. Run it with `pnpm dev`, or build first with ' +
        '`pnpm --filter @shop/api build`.',
    );
    process.exit(1);
  }
  await sleep(POLL_MS);
}

const child = spawn(process.execPath, ['--watch', '--env-file-if-exists=../../.env', ENTRY], {
  stdio: 'inherit',
  // Its own process group: Ctrl-C (or `pnpm dev` stopping its group) then reaches the worker
  // once, through the forwarding below, instead of also directly. A second SIGINT during Nest's
  // shutdown kills the worker mid-way, so the graceful path could not be seen (#183 I13).
  detached: true,
  // PORT is the worker's health port. The root .env's PORT belongs to the API; a variable set
  // here wins over the file (Node's --env-file never overrides the real environment).
  env: { ...process.env, PORT: process.env.WORKER_PORT ?? DEFAULT_PORT },
});
for (const signal of /** @type {const} */ (['SIGINT', 'SIGTERM', 'SIGHUP'])) {
  process.on(signal, () => {
    child.kill(signal);
  });
}
child.once('exit', (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0);
});
