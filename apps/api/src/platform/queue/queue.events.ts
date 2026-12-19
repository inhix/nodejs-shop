import { z } from 'zod';

import { defineEvent } from '../outbox/outbox-event.js';
import { QUEUE_NAMES } from './queues.js';

/**
 * A job ran out of retries (#295): it is kept as failed and nothing will run it again. Names and
 * counts only, never the job's data, which may hold personal data (CLAUDE.md).
 */
const payloadSchema = z
  .object({
    queue: z.enum(QUEUE_NAMES),
    jobName: z.string().max(100),
    jobId: z.string().max(200).nullable(),
    attempts: z.int().min(1),
    /** The error's class, e.g. `FiscalProviderError`; never its message. */
    errorClass: z.string().max(100),
  })
  .strict();

export type JobFailedPayload = z.infer<typeof payloadSchema>;

export const jobFailed = defineEvent('job.failed', payloadSchema);
