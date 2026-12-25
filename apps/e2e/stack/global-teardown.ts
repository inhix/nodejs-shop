import { existsSync, readFileSync } from 'node:fs';

import { removeContainers } from './containers.ts';
import { stop } from './processes.ts';
import { ADMIN_CONTAINERS, STATE_FILE } from './stack-config.ts';
import type { StackState } from './stack-config.ts';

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
  await stop(pids);
  removeContainers(ADMIN_CONTAINERS);
}
