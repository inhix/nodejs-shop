import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { auditLog } from '../../src/platform/audit/audit.schema.js';
import { outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { resetSecondFactor } from '../../src/users/second-factor-command.js';
import { newSessionToken, hashSessionToken } from '../../src/users/session-policy.js';
import { secondFactors, sessions, users } from '../../src/users/users.schema.js';
import { fakeIo } from '../support/command-io.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

describe('reset-second-factor (real Postgres)', () => {
  let database: MigratedDatabase;
  let counter = 0;

  beforeAll(async () => {
    database = await createTestDatabase();
  });

  afterAll(async () => {
    await database.stop();
  });

  /** An admin who is signed in, by default with a second factor. */
  async function admin(options: { secondFactor: boolean } = { secondFactor: true }) {
    counter += 1;
    const email = `admin${String(counter)}@example.com`;
    const [user] = await database.db
      .insert(users)
      .values({
        email,
        passwordHash: 'not used',
        firstName: 'Олег',
        lastName: 'Бондар',
        role: 'admin',
      })
      .returning({ id: users.id });
    if (user === undefined) throw new Error('No user inserted');
    await database.db.insert(sessions).values({
      tokenHash: hashSessionToken(newSessionToken()),
      userId: user.id,
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    if (options.secondFactor) {
      await database.db
        .insert(secondFactors)
        .values({ userId: user.id, secretSealed: 'sealed', lastUsedStep: 1 });
    }
    return { id: user.id, email };
  }

  async function stateOf(userId: string) {
    const { db } = database;
    const events = await db
      .select({ type: outboxEvents.eventType, payload: outboxEvents.payload })
      .from(outboxEvents)
      .where(eq(outboxEvents.aggregateId, userId))
      .orderBy(outboxEvents.id);
    const [user] = await db.select().from(users).where(eq(users.id, userId));
    return {
      passwordKept: user?.passwordHash === 'not used',
      secondFactors: await db.$count(secondFactors, eq(secondFactors.userId, userId)),
      sessions: await db.$count(sessions, eq(sessions.userId, userId)),
      audit: (await db.select().from(auditLog).where(eq(auditLog.entityId, userId))).map(
        ({ action, actorId, requestId }) => ({ action, actorId, requestId }),
      ),
      emails: events,
    };
  }

  const untouched = { passwordKept: true, secondFactors: 1, sessions: 1, audit: [], emails: [] };

  it('removes it, signs the person out and records it, for that person only', async () => {
    const [owner, colleague] = [await admin(), await admin()];
    const { io, out } = fakeIo({ interactive: false });
    expect(await resetSecondFactor(['--email', owner.email, '--yes'], io, database.db)).toBe(0);
    expect(out.join('\n')).toContain('was removed');
    expect(await stateOf(owner.id)).toEqual({
      // Whoever knows the old password could otherwise set up a phone of their own (#575).
      passwordKept: false,
      secondFactors: 0,
      sessions: 0,
      audit: [
        { action: 'second_factor.reset', actorId: null, requestId: 'cli:reset-second-factor' },
      ],
      emails: [
        { type: 'user.second_factor_changed', payload: { userId: owner.id, change: 'reset' } },
        {
          type: 'user.password_reset_requested',
          payload: { userId: owner.id, reason: 'second_factor_reset' },
        },
      ],
    });
    expect(await stateOf(colleague.id)).toEqual(untouched);
  });

  it('asks first at a terminal, and only "y" goes on', async () => {
    const owner = await admin();
    const no = fakeIo({ interactive: true, answers: [''] });
    expect(await resetSecondFactor(['--email', owner.email], no.io, database.db)).toBe(1);
    expect(await stateOf(owner.id)).toEqual(untouched);
    const yes = fakeIo({ interactive: true, answers: ['y'] });
    expect(await resetSecondFactor(['--email', owner.email], yes.io, database.db)).toBe(0);
    expect((await stateOf(owner.id)).secondFactors).toBe(0);
  });

  it('needs --yes when nobody can be asked', async () => {
    const owner = await admin();
    const { io, errors } = fakeIo({ interactive: false });
    expect(await resetSecondFactor(['--email', owner.email], io, database.db)).toBe(1);
    expect(errors.join('\n')).toContain('--yes');
    expect(await stateOf(owner.id)).toEqual(untouched);
  });

  it('leaves someone without a second factor signed in', async () => {
    const owner = await admin({ secondFactor: false });
    const { io, out } = fakeIo({ interactive: false });
    expect(await resetSecondFactor(['--email', owner.email, '--yes'], io, database.db)).toBe(0);
    expect(out.join('\n')).toContain('has no second factor');
    expect(await stateOf(owner.id)).toEqual({
      passwordKept: true,
      secondFactors: 0,
      sessions: 1,
      audit: [],
      emails: [],
    });
  });

  it('says so when nobody has the email', async () => {
    const { io, errors } = fakeIo({ interactive: false });
    const argv = ['--email', 'nobody@example.com', '--yes'];
    expect(await resetSecondFactor(argv, io, database.db)).toBe(1);
    expect(errors.join('\n')).toContain('No user has the email');
  });

  it.each([
    ['no email', ['--yes']],
    ['an invalid email', ['--email', 'not-an-email']],
    ['an unknown option', ['--email', 'x@example.com', '--force']],
  ])('answers wrong usage (%s) with exit code 2', async (_case, argv) => {
    expect(await resetSecondFactor(argv, fakeIo({ interactive: false }).io, database.db)).toBe(2);
  });
});
