import { randomUUID } from 'node:crypto';

import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { auditLog } from '../../src/platform/audit/audit.schema.js';
import { AuditService } from '../../src/platform/audit/audit.service.js';
import type { AuditContext } from '../../src/platform/audit/audit.service.js';
import { users } from '../../src/users/users.schema.js';
import {
  CHECK_VIOLATION,
  rejection,
  RESTRICT_VIOLATION,
  startMigratedDatabase,
} from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

/** SQLSTATE the append-only trigger raises. */
const INSUFFICIENT_PRIVILEGE = '42501';

describe('audit log (real Postgres)', () => {
  let database: MigratedDatabase;
  let audit: AuditService;
  let userCounter = 0;

  beforeAll(async () => {
    database = await startMigratedDatabase();
    audit = new AuditService(database.db);
  });

  afterAll(async () => {
    await database.stop();
  });

  async function newUser(): Promise<string> {
    userCounter += 1;
    const [user] = await database.db
      .insert(users)
      .values({
        email: `audit${String(userCounter)}@example.com`,
        passwordHash: 'not a real hash',
        firstName: 'Admin',
        lastName: 'User',
        role: 'admin',
      })
      .returning({ id: users.id });
    if (user === undefined) throw new Error('No user inserted');
    return user.id;
  }

  async function rowsFor(entityId: string) {
    return database.db.select().from(auditLog).where(eq(auditLog.entityId, entityId));
  }

  /** The SQLSTATE of a rejected query, for errors that name no constraint (triggers). */
  async function sqlState(query: Promise<unknown>): Promise<string | undefined> {
    try {
      await query;
    } catch (error) {
      return error !== null && typeof error === 'object' && 'code' in error
        ? String(error.code)
        : undefined;
    }
    throw new Error('Expected Postgres to reject the query');
  }

  it('records who changed what, in which request', async () => {
    const actorId = await newUser();
    const entityId = randomUUID();
    const context: AuditContext = { actorId, requestId: 'req-1' };
    await audit.record(
      {
        action: 'user.role_changed',
        entityType: 'user',
        entityId,
        changes: { role: { from: 'customer', to: 'staff' } },
      },
      context,
    );
    expect(await rowsFor(entityId)).toEqual([
      expect.objectContaining({
        actorId,
        action: 'user.role_changed',
        entityType: 'user',
        changes: { role: { from: 'customer', to: 'staff' } },
        requestId: 'req-1',
      }),
    ]);
  });

  it('records system actions without an actor', async () => {
    const entityId = randomUUID();
    await audit.record(
      { action: 'order.completed', entityType: 'order', entityId },
      { actorId: null, requestId: 'job:42' },
    );
    expect(await rowsFor(entityId)).toEqual([
      expect.objectContaining({ actorId: null, changes: {}, requestId: 'job:42' }),
    ]);
  });

  it('commits with the change it describes, or not at all', async () => {
    const actorId = await newUser();
    const committed = randomUUID();
    const rolledBack = randomUUID();
    await database.db.transaction(async (tx) => {
      await audit.record(
        { action: 'user.signed_out', entityType: 'user', entityId: committed },
        { actorId, requestId: null },
        tx,
      );
    });
    await expect(
      database.db.transaction(async (tx) => {
        await audit.record(
          { action: 'user.signed_out', entityType: 'user', entityId: rolledBack },
          { actorId, requestId: null },
          tx,
        );
        throw new Error('the change failed');
      }),
    ).rejects.toThrow('the change failed');
    expect(await rowsFor(committed)).toHaveLength(1);
    expect(await rowsFor(rolledBack)).toEqual([]);
  });

  it('refuses changes that look like secrets, writing nothing', async () => {
    const entityId = randomUUID();
    await expect(
      audit.record(
        {
          action: 'user.password_changed',
          entityType: 'user',
          entityId,
          changes: { passwordHash: { from: 'old', to: 'new' } },
        },
        { actorId: null, requestId: null },
      ),
    ).rejects.toThrow('passwordHash');
    expect(await rowsFor(entityId)).toEqual([]);
  });

  it.each(['RoleChanged', 'user', 'user.role changed', 'user.role.changed'])(
    'rejects the action name %j',
    async (action) => {
      const error = await rejection(
        audit.record(
          { action, entityType: 'user', entityId: randomUUID() },
          { actorId: null, requestId: null },
        ),
      );
      expect(error).toEqual({ code: CHECK_VIOLATION, constraint: 'audit_log_action_format' });
    },
  );

  describe('is append-only', () => {
    it.each([
      ['UPDATE', `UPDATE audit_log SET action = 'user.tampered'`],
      ['DELETE', 'DELETE FROM audit_log'],
      ['TRUNCATE', 'TRUNCATE audit_log'],
    ])('rejects %s', async (_operation, statement) => {
      await audit.record(
        { action: 'user.role_changed', entityType: 'user', entityId: randomUUID() },
        { actorId: null, requestId: null },
      );
      const before = await database.db.select().from(auditLog);
      expect(await sqlState(database.pool.query(statement))).toBe(INSUFFICIENT_PRIVILEGE);
      expect(await database.db.select().from(auditLog)).toEqual(before);
    });

    it('keeps actors from being deleted while they have entries', async () => {
      const actorId = await newUser();
      await audit.record(
        { action: 'user.role_changed', entityType: 'user', entityId: randomUUID() },
        { actorId, requestId: null },
      );
      const error = await rejection(database.db.delete(users).where(eq(users.id, actorId)));
      expect(error).toEqual({
        code: RESTRICT_VIOLATION,
        constraint: 'audit_log_actor_id_users_id_fk',
      });
    });
  });
});
