import { sql } from 'drizzle-orm';
import { check, index, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';

import { id, timestamps } from '../../database/columns.js';
import { users } from '../../users/users.schema.js';

/** `{ field: { from, to } }`: only the fields the action changed. */
export type AuditChanges = Readonly<
  Record<string, { readonly from: unknown; readonly to: unknown }>
>;

/**
 * Who changed what (docs/architecture.md, "Shipping, fiscalization and platform"). Written only
 * through `AuditService`, in the caller's transaction. Append-only: a trigger (migration
 * `0005`) rejects UPDATE, DELETE and TRUNCATE. `updated_at` exists only because every table
 * has one; it never changes.
 */
export const auditLog = pgTable(
  'audit_log',
  {
    id: id(),
    /** `null` for the system (scheduled jobs, webhooks). Users are anonymized, never deleted. */
    actorId: uuid().references(() => users.id, { onDelete: 'restrict' }),
    /** `<entity>.<verb>` in snake_case, e.g. `user.role_changed`. */
    action: text().notNull(),
    /** The table-level kind of thing changed, e.g. `user`, `product`. No FK: any module. */
    entityType: text().notNull(),
    entityId: uuid().notNull(),
    changes: jsonb().$type<AuditChanges>().notNull().default({}),
    /** The HTTP request ID, or a job reference for background work. */
    requestId: text(),
    ...timestamps(),
  },
  (table) => [
    check('audit_log_action_format', sql`${table.action} ~ '^[a-z][a-z_]*\\.[a-z][a-z_]*$'`),
    check('audit_log_entity_type_format', sql`${table.entityType} ~ '^[a-z][a-z_]*$'`),
    check('audit_log_changes_object', sql`jsonb_typeof(${table.changes}) = 'object'`),
    index('audit_log_entity_idx').on(table.entityType, table.entityId, table.createdAt),
    index('audit_log_actor_idx').on(table.actorId, table.createdAt),
  ],
);
