import { parseArgs } from 'node:util';

import {
  emailSchema,
  newPasswordSchema,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  personNameSchema,
} from '@shop/contracts';
import { eq } from 'drizzle-orm';

import type { Database } from '../database/drizzle.js';
import { isUniqueViolation } from '../database/errors.js';
import { AuditService } from '../platform/audit/audit.service.js';
import type { BreachedPasswordChecker } from './breached-passwords.js';
import { hashPassword } from './password.js';
import { PostgresSessionStore } from './session.store.js';
import { users } from './users.schema.js';

export const USAGE = `Create the first admin, or promote an existing user to admin.

Usage: pnpm --filter @shop/api create-admin --email <email> [options]

  --email <email>       required
  --first-name <name>   required for a new user
  --last-name <name>    required for a new user
  --password-stdin      read the password from stdin instead of prompting
  --yes                 promote an existing user without asking

A promoted user gets the new password too: their old one stops working.
`;

/** Recorded as the audit entry's request ID, so the log shows where the change came from. */
const AUDIT_REQUEST_ID = 'cli:create-admin';

export interface BootstrapIo {
  /** True when a person is at the terminal; otherwise nothing can be asked. */
  readonly interactive: boolean;
  prompt(question: string, options: { readonly hidden: boolean }): Promise<string>;
  /** Everything piped to stdin (`--password-stdin`). */
  readStdin(): Promise<string>;
  out(line: string): void;
  error(line: string): void;
}

export interface BootstrapDeps {
  readonly db: Database;
  readonly breachedPasswords: BreachedPasswordChecker;
}

/** Exit codes: 0 done, 1 refused or failed, 2 wrong usage. */
export async function createAdmin(
  argv: readonly string[],
  io: BootstrapIo,
  deps: BootstrapDeps,
): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: {
        email: { type: 'string' },
        'first-name': { type: 'string' },
        'last-name': { type: 'string' },
        'password-stdin': { type: 'boolean', default: false },
        yes: { type: 'boolean', default: false },
      },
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

  // A first look, to know what to ask; the transaction below locks the row and looks again.
  const [existing] = await deps.db
    .select({ id: users.id, role: users.role })
    .from(users)
    .where(eq(users.email, email.data))
    .limit(1);
  if (existing?.role === 'admin') {
    io.out(`${email.data} is already an admin. Nothing changed.`);
    return 0;
  }

  let names: { firstName: string; lastName: string } | undefined;
  if (existing === undefined) {
    const firstName = personNameSchema.safeParse(values['first-name']);
    const lastName = personNameSchema.safeParse(values['last-name']);
    if (!firstName.success || !lastName.success) {
      io.error(
        `--first-name and --last-name (1 to 100 characters) are required for a new user.\n\n${USAGE}`,
      );
      return 2;
    }
    names = { firstName: firstName.data, lastName: lastName.data };
  } else if (!values.yes) {
    if (!io.interactive) {
      io.error(`${email.data} exists as ${existing.role}. Pass --yes to promote it to admin.`);
      return 1;
    }
    const answer = await io.prompt(
      `${email.data} exists as ${existing.role}. Promote to admin with a new password? [y/N] `,
      { hidden: false },
    );
    if (answer.trim().toLowerCase() !== 'y') {
      io.out('Nothing changed.');
      return 1;
    }
  }

  // Also when promoting: anyone can sign up with any email (verification comes in Phase 4),
  // so the account's current password may be a stranger's. The admin gets a new one (#93).
  const secret = await readNewSecret(io, values['password-stdin']);
  if (typeof secret === 'number') return secret;
  if (!newPasswordSchema.safeParse(secret).success) {
    io.error(
      `The password must be ${String(PASSWORD_MIN_LENGTH)} to ${String(PASSWORD_MAX_LENGTH)} characters long.`,
    );
    return 1;
  }
  const breach = await deps.breachedPasswords.check(secret);
  if (breach === 'breached') {
    io.error('This password has appeared in a data breach. Choose another one.');
    return 1;
  }
  // Unlike sign-up, this fails closed: an operator can retry, and this is the strongest account.
  if (breach === 'unavailable') {
    io.error(
      'Could not check the password against known data breaches (HIBP did not answer). Nothing changed; try again later.',
    );
    return 1;
  }
  const passwordHash = await hashPassword(secret);

  const outcome = await saveAdmin(deps.db, email.data, existing?.id, names, passwordHash);
  switch (outcome) {
    case 'created':
      io.out(`Admin ${email.data} created. Sign in to the admin app with this email.`);
      return 0;
    case 'promoted':
      io.out(
        `${email.data} is now an admin with the new password. Their existing sessions were ended.`,
      );
      return 0;
    case 'changed':
      io.error(`${email.data} changed while this ran. Nothing changed; run create-admin again.`);
      return 1;
  }
}

type SaveOutcome = 'created' | 'promoted' | 'changed';

/**
 * Creates or promotes the admin in one transaction, after locking the user row and checking
 * it is still the account the operator confirmed (the same ID, not an admin already): a
 * sign-up with the email at the same moment is neither overwritten nor a crash. A role change
 * in between (customer to staff) is still promoted, since the operator asked for an admin; the
 * audit entry records the role it had.
 */
async function saveAdmin(
  db: Database,
  email: string,
  existingId: string | undefined,
  names: { firstName: string; lastName: string } | undefined,
  passwordHash: string,
): Promise<SaveOutcome> {
  const audit = new AuditService(db);
  const sessionStore = new PostgresSessionStore(db);
  const context = { actorId: null, requestId: AUDIT_REQUEST_ID };
  try {
    return await db.transaction(async (tx): Promise<SaveOutcome> => {
      const [current] = await tx
        .select({ id: users.id, role: users.role, emailVerifiedAt: users.emailVerifiedAt })
        .from(users)
        .where(eq(users.email, email))
        .for('update');

      if (existingId === undefined) {
        if (current !== undefined || names === undefined) return 'changed';
        const [user] = await tx
          .insert(users)
          // Created by the operator on the server: the address is trusted (#267, decision 3).
          .values({ email, passwordHash, ...names, role: 'admin', emailVerifiedAt: new Date() })
          .returning({ id: users.id });
        if (user === undefined) throw new Error('User insert returned no row');
        await audit.record(
          {
            action: 'user.admin_created',
            entityType: 'user',
            entityId: user.id,
            changes: { role: { from: null, to: 'admin' } },
          },
          context,
          tx,
        );
        return 'created';
      }

      if (current?.id !== existingId || current.role === 'admin') return 'changed';
      await tx
        .update(users)
        .set({
          role: 'admin',
          passwordHash,
          emailVerifiedAt: current.emailVerifiedAt ?? new Date(),
        })
        .where(eq(users.id, current.id));
      // ADR 0012: a role change ends the user's sessions, so the staff lifetime applies.
      await sessionStore.revokeAllForUser(current.id, tx);
      await audit.record(
        {
          action: 'user.role_changed',
          entityType: 'user',
          entityId: current.id,
          changes: { role: { from: current.role, to: 'admin' } },
        },
        context,
        tx,
      );
      // No `changes`: the audit log never holds anything about the password itself.
      await audit.record(
        { action: 'user.password_replaced', entityType: 'user', entityId: current.id },
        context,
        tx,
      );
      return 'promoted';
    });
  } catch (error) {
    // Someone signed up with this email after the lock found no row to lock.
    if (isUniqueViolation(error, 'users_email_unique')) return 'changed';
    throw error;
  }
}

/** The new password, or an exit code. Never from an argument or variable (shell history). */
async function readNewSecret(io: BootstrapIo, fromStdin: boolean): Promise<string | number> {
  if (fromStdin) return (await io.readStdin()).replace(/\r?\n$/, '');
  if (!io.interactive) {
    io.error('No terminal to ask for the password. Pipe it in with --password-stdin.');
    return 2;
  }
  const first = await io.prompt('Password: ', { hidden: true });
  const second = await io.prompt('Repeat the password: ', { hidden: true });
  if (first !== second) {
    io.error('The passwords do not match. Nothing changed.');
    return 1;
  }
  return first;
}
