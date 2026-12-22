import { existsSync, readFileSync } from 'node:fs';

import { docker } from './processes.js';
import { CONTAINERS, STATE_FILE } from './stack-config.js';
import type { StackState } from './stack-config.js';

function alive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Stops what the setup started (#342): its processes first, waiting for them to exit (the
 * worker closes its Redis connections on the way out, so Redis must still be there), then the
 * containers and their data. Anything still running after 15 s is killed.
 */
export default async function globalTeardown(): Promise<void> {
  // To look at a failure: `E2E_KEEP_STACK=1 pnpm e2e` leaves everything running; the next run
  // replaces it (the setup removes old containers; stop old processes from \`.stack/stack.json\`).
  if (process.env.E2E_KEEP_STACK === '1') return;
  const pids = existsSync(STATE_FILE)
    ? (JSON.parse(readFileSync(STATE_FILE, 'utf8')) as StackState).pids
    : [];
  for (const pid of pids) {
    try {
      process.kill(-pid, 'SIGTERM');
    } catch {
      // Already gone.
    }
  }
  const until = Date.now() + 15_000;
  while (pids.some(alive) && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  for (const pid of pids.filter(alive)) process.kill(-pid, 'SIGKILL');
  for (const name of Object.values(CONTAINERS)) {
    try {
      docker(['rm', '-f', name]);
    } catch {
      // Already gone.
    }
  }
}
