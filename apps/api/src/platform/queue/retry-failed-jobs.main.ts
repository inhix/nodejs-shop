/**
 * `pnpm --filter @shop/api retry-failed-jobs` (docs/runbooks/money-problems.md); in the API image
 * `node dist/platform/queue/retry-failed-jobs.main.js`. Never imported by the app.
 */
import { z } from 'zod';

import { retryFailedJobs } from './retry-failed-jobs.js';

/** Redis that does not answer within this long fails the command instead of hanging it. */
const TIMEOUT_MS = 30_000;

const env = z.object({ REDIS_URL: z.url({ protocol: /^rediss?$/ }) }).safeParse(process.env);
if (!env.success) {
  process.stderr.write('REDIS_URL is missing or invalid\n');
  process.exit(2);
}
const timeout = setTimeout(() => {
  process.stderr.write(`Not finished within ${String(TIMEOUT_MS / 1_000)} s: is Redis up?\n`);
  process.exit(1);
}, TIMEOUT_MS);

process.exitCode = await retryFailedJobs(
  process.argv.slice(2),
  {
    out: (line) => process.stdout.write(`${line}\n`),
    error: (line) => process.stderr.write(`${line}\n`),
  },
  env.data.REDIS_URL,
);
clearTimeout(timeout);
