import { Inject, Injectable } from '@nestjs/common';

import { DRIZZLE } from '../../database/database.module.js';
import type { Database, DbExecutor } from '../../database/drizzle.js';
import { auditLog } from './audit.schema.js';
import type { AuditChanges } from './audit.schema.js';

/** Who acted and in which request, passed explicitly from the controller (not ambient). */
export interface AuditContext {
  /** `null` when the system acts (scheduled jobs, webhooks). */
  readonly actorId: string | null;
  /** The HTTP request ID, or a job reference such as `job:<id>`. */
  readonly requestId: string | null;
}

export interface AuditEntry {
  /** `<entity>.<verb>`, e.g. `user.role_changed`. */
  readonly action: string;
  readonly entityType: string;
  readonly entityId: string;
  /** Only the changed fields. Never secrets; mask full personal data (e.g. emails). */
  readonly changes?: AuditChanges;
}

/** Key names that suggest a secret; recording one is a programming error. */
const SECRET_KEY = /password|token|secret|hash|api_?key|credential/i;

/** Every key in `changes`, nested ones included, that looks like a secret. */
export function secretKeys(value: unknown, path = ''): string[] {
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, nested]) => {
    const keyPath = path === '' ? key : `${path}.${key}`;
    return [...(SECRET_KEY.test(key) ? [keyPath] : []), ...secretKeys(nested, keyPath)];
  });
}

/**
 * The audit log (decisions in #67; what to audit in docs/api-conventions.md). Pass the
 * caller's transaction, so the change and its audit row are committed together or not at all.
 */
@Injectable()
export class AuditService {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  async record(
    entry: AuditEntry,
    context: AuditContext,
    executor: DbExecutor = this.db,
  ): Promise<void> {
    const secrets = secretKeys(entry.changes ?? {});
    if (secrets.length > 0) {
      throw new Error(`Audit changes must not contain secrets: ${secrets.join(', ')}`);
    }
    await executor.insert(auditLog).values({
      actorId: context.actorId,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      changes: entry.changes ?? {},
      requestId: context.requestId,
    });
  }
}
