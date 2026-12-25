import { parseArgs } from 'node:util';

import { emailSchema } from '@shop/contracts';
import { eq } from 'drizzle-orm';

import type { Database } from '../database/drizzle.js';
import { AuditService } from '../platform/audit/audit.service.js';
import { OutboxService } from '../platform/outbox/outbox.service.js';
import type { CommandIo } from './command-line.js';
import { PasswordResetService } from './password-reset.service.js';
import { SecondFactorChanges } from './second-factor-changes.js';
import { removeSecondFactor } from './second-factor-reset.js';
import { PostgresSessionStore } from './session.store.js';
import { secondFactors, users } from './users.schema.js';

const USAGE = `Remove a staff member's second factor, after a lost phone and lost recovery codes.

Usage: pnpm --filter @shop/api reset-second-factor --email <email> [--yes]

  --email <email>   required
  --yes             do not ask first

They are signed out everywhere and their password stops working. They get an email with a link to
set a new one, then sign in with it and set up a new phone.
`;

/** Recorded as the audit entry's request ID, so the log shows where the change came from. */
const AUDIT_REQUEST_ID = 'cli:reset-second-factor';

/**
 * For someone no admin can help in the app, above all the only admin (ADR 0037): whoever runs
 * this already has the database. Exit codes: 0 done or nothing to do, 1 refused, 2 wrong usage.
 */
export async function resetSecondFactor(
  argv: readonly string[],
  io: CommandIo,
  db: Database,
): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: { email: { type: 'string' }, yes: { type: 'boolean', default: false } },
      strict: true,
    }));
  } catch (error) {
    io.error(`${error instanceof Error ? error.message : String(error)}\n\n${USAGE}`);
    return 2;
  }
  const email = emailSchema.safeParse(values.email);
  if (!email.success) {
    io.error(`A valid --email is required.\n\n${USAGE}`);
    return 2;
  }

  const [user] = await db
    .select({ id: users.id, role: users.role, secondFactorId: secondFactors.id })
    .from(users)
    .leftJoin(secondFactors, eq(secondFactors.userId, users.id))
    .where(eq(users.email, email.data))
    .limit(1);
  if (user === undefined) {
    io.error(`No user has the email ${email.data}. Nothing changed.`);
    return 1;
  }
  const none = `${email.data} has no second factor. Nothing changed.`;
  if (user.secondFactorId === null) {
    io.out(none);
    return 0;
  }

  if (!values.yes) {
    if (!io.interactive) {
      io.error(`Pass --yes to remove the second factor of ${email.data} (${user.role}).`);
      return 1;
    }
    const answer = await io.prompt(
      `Remove the second factor of ${email.data} (${user.role}), end their password and sign them out? [y/N] `,
      { hidden: false },
    );
    if (answer.trim().toLowerCase() !== 'y') {
      io.out('Nothing changed.');
      return 1;
    }
  }

  const outbox = new OutboxService(db);
  const removed = await db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, user.id)).for('update');
    return removeSecondFactor(user.id, {
      tx,
      sessions: new PostgresSessionStore(db),
      changes: new SecondFactorChanges(new AuditService(db), outbox),
      passwordReset: new PasswordResetService(db, outbox),
      by: { actorId: null, requestId: AUDIT_REQUEST_ID },
    });
  });
  // Removed by an admin while this waited for an answer.
  io.out(
    removed
      ? `The second factor of ${email.data} was removed. They are signed out and get an email with a link to set a new password.`
      : none,
  );
  return 0;
}
