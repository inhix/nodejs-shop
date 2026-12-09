import { Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';

import type { JobHandler } from '../platform/queue/job-handler.js';
import { SESSION_STORE } from './session.store.js';
import type { SessionStore } from './session.store.js';

/** Rows deleted per statement, so no single delete holds locks for long. */
export const SESSION_CLEANUP_BATCH = 1_000;

const HOUR_MS = 60 * 60 * 1000;

/**
 * Deletes expired sessions every hour (ADR 0012; U3 in the December 2026 review). Expired
 * sessions already fail authentication; this only keeps the table from growing forever.
 * Idempotent: a second run finds nothing left to delete.
 */
@Injectable()
export class SessionCleanupJob implements JobHandler<Record<string, never>> {
  readonly queue = 'housekeeping';
  readonly name = 'sessions.delete_expired';
  readonly schema = z.object({}).strict();
  readonly schedule = { everyMs: HOUR_MS };

  private readonly logger = new Logger(SessionCleanupJob.name);

  constructor(@Inject(SESSION_STORE) private readonly sessions: SessionStore) {}

  async handle(): Promise<void> {
    // One cut-off for the whole run, so sessions that expire meanwhile wait for the next one.
    const now = new Date();
    let total = 0;
    for (;;) {
      const deleted = await this.sessions.deleteExpired(now, SESSION_CLEANUP_BATCH);
      total += deleted;
      if (deleted < SESSION_CLEANUP_BATCH) break;
    }
    if (total > 0) this.logger.log({ deleted: total }, 'Deleted expired sessions');
  }
}
