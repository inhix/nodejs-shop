import { parseArgs } from 'node:util';

import { Queue } from 'bullmq';
import type { Job } from 'bullmq';

import { createQueueRedisClient, queueConnection } from './queue-redis.js';
import { QUEUE_NAMES, QUEUE_PREFIX } from './queues.js';

const USAGE = `List the jobs that failed for good, and run them again.

Usage: pnpm --filter @shop/api retry-failed-jobs [--id <job id>]... [--name <job name>]

  without options   only list them; nothing changes
  --id <job id>     run this job again (the ID from the alert or the log); may be repeated
  --name <job name> run every failed job of this kind again, e.g. shipping.create_waybill

The worker runs them, so it must be running. Fix the cause first.
`;

const REASON_LENGTH = 200;

interface Output {
  out(line: string): void;
  error(line: string): void;
}

/**
 * For developers, after a provider's outage (#433 R3, docs/runbooks/money-problems.md). Handlers
 * are idempotent (ADR 0018), so running a job again never does its work twice. Never prints a
 * job's data, which may hold personal data. Exit codes: 0 done, 1 not (all) found or not (all)
 * run again, 2 wrong usage.
 */
export async function retryFailedJobs(
  argv: readonly string[],
  io: Output,
  redisUrl: string,
): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: { id: { type: 'string', multiple: true }, name: { type: 'string' } },
      strict: true,
    }));
  } catch (error) {
    io.error(`${error instanceof Error ? error.message : String(error)}\n\n${USAGE}`);
    return 2;
  }
  const ids = new Set(values.id ?? []);
  if (ids.size > 0 && values.name !== undefined) {
    io.error(`Use --id or --name, not both.\n\n${USAGE}`);
    return 2;
  }

  const client = createQueueRedisClient(redisUrl);
  const queues = QUEUE_NAMES.map(
    (name) => new Queue(name, { connection: queueConnection(client), prefix: QUEUE_PREFIX }),
  );
  try {
    // `getFailed()` without a range answers all of them, newest first.
    const failed = (await Promise.all(queues.map((queue) => queue.getFailed()))).flat();
    if (ids.size === 0 && values.name === undefined) {
      list(failed, io);
      return 0;
    }
    const chosen = failed.filter((job) => ids.has(job.id ?? '') || job.name === values.name);
    const found = new Set(chosen.map((job) => job.id));
    const missing = [...ids].filter((id) => !found.has(id));
    for (const id of missing) io.error(`No failed job has the ID ${id}.`);
    if (values.name !== undefined && chosen.length === 0) {
      io.error(`No failed job is named ${values.name}.`);
      return 1;
    }
    let refused = 0;
    for (const job of chosen) {
      try {
        // Its attempts start again, so it gets all its retries, not one last try.
        await job.retry('failed', { resetAttemptsMade: true });
        io.out(`Runs again: ${job.name} ${String(job.id)}`);
      } catch (error) {
        // Somebody else has just run it again, or its 30 days ended.
        refused += 1;
        io.error(`Not run again: ${job.name} ${String(job.id)}: ${messageOf(error)}`);
      }
    }
    return missing.length + refused === 0 ? 0 : 1;
  } finally {
    await Promise.all(queues.map((queue) => queue.close()));
    if (client.isOpen) client.destroy();
  }
}

function list(failed: readonly Job[], io: Output): void {
  if (failed.length === 0) {
    io.out('No failed jobs.');
    return;
  }
  for (const job of failed) {
    const at =
      job.finishedOn === undefined ? 'unknown time' : new Date(job.finishedOn).toISOString();
    io.out(`${at}  ${job.name}  ${String(job.id)}`);
    // Cleaned of query values when it was stored (#183 I4).
    io.out(`    ${(job.failedReason.split('\n')[0] ?? '').slice(0, REASON_LENGTH)}`);
  }
  io.out(`${String(failed.length)} failed. Run them again with --id or --name.`);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
