/**
 * `pnpm --filter @shop/api shipping:sync` (#241, decision 8): asks the worker to sync the
 * Nova Poshta directory now instead of at 03:00. It only queues the job: the worker runs it,
 * with the same lock and retries as the nightly run, so `pnpm dev` (or a worker) must be running
 * with `NOVA_POSHTA_API_KEY` set. Never imported by the app.
 */
import { Queue } from 'bullmq';
import { z } from 'zod';

import { createQueueRedisClient, queueConnection } from '../platform/queue/queue-redis.js';
import { QUEUE_PREFIX } from '../platform/queue/queues.js';

/** Redis that does not answer within this long fails the command instead of hanging it. */
const TIMEOUT_MS = 10_000;

const env = z.object({ REDIS_URL: z.url({ protocol: /^rediss?$/ }) }).safeParse(process.env);
if (!env.success) {
  process.stderr.write('REDIS_URL is missing or invalid: copy it from .env.example to .env\n');
  process.exit(1);
}

const client = createQueueRedisClient(env.data.REDIS_URL);
const queue = new Queue('shipping', { connection: queueConnection(client), prefix: QUEUE_PREFIX });
const timeout = setTimeout(() => {
  process.stderr.write(`Redis did not answer within ${String(TIMEOUT_MS / 1_000)} s\n`);
  process.exit(1);
}, TIMEOUT_MS);

try {
  // A new ID each time, so a manual run is never mistaken for an earlier one.
  const job = await queue.add(
    'shipping.sync_directory',
    {},
    {
      jobId: `shipping.sync_directory.manual-${String(Date.now())}`,
    },
  );
  process.stdout.write(
    `Queued directory sync ${String(job.id)}. The worker runs it; watch its log for ` +
      '"Synced the delivery directory".\n',
  );
} finally {
  clearTimeout(timeout);
  await queue.close();
  await client.quit().catch(() => undefined);
}
