import { parseArgs } from 'node:util';

import { emailSchema, newPasswordSchema } from '@shop/contracts';
import { eq } from 'drizzle-orm';

import type { Database } from '../database/drizzle.js';
import { AuditService } from '../platform/audit/audit.service.js';
import type { BreachedPasswordChecker } from './breached-passwords.js';
import { hashPassword } from './password.js';
import { sessions, users } from './users.schema.js';

export const USAGE = `Create the first admin, or promote an existing user to admin.

Usage: pnpm --filter @shop/api create-admin --email <email> [options]

  --email <email>       required
  --first-name <name>   required for a new user
  --last-name <name>    required for a new user
  --password-stdin      read the password from stdin instead of prompting
  --yes                 promote an existing user without asking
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

  const [existing] = await deps.db
    .select({ id: users.id, role: users.role })
    .from(users)
    .where(eq(users.email, email.data))
    .limit(1);
  const audit = new AuditService(deps.db);

  if (existing !== undefined) {
    if (existing.role === 'admin') {
      io.out(`${email.data} is already an admin. Nothing changed.`);
      return 0;
    }
    if (!values.yes) {
      if (!io.interactive) {
        io.error(`${email.data} exists as ${existing.role}. Pass --yes to promote it to admin.`);
        return 1;
      }
      const answer = await io.prompt(
        `${email.data} exists as ${existing.role}. Promote to admin? [y/N] `,
        { hidden: false },
      );
      if (answer.trim().toLowerCase() !== 'y') {
        io.out('Nothing changed.');
        return 1;
      }
    }
    await deps.db.transaction(async (tx) => {
      await tx.update(users).set({ role: 'admin' }).where(eq(users.id, existing.id));
      // ADR 0012: a role change ends the user's sessions, so the staff lifetime applies.
      await tx.delete(sessions).where(eq(sessions.userId, existing.id));
      await audit.record(
        {
          action: 'user.role_changed',
          entityType: 'user',
          entityId: existing.id,
          changes: { role: { from: existing.role, to: 'admin' } },
        },
        { actorId: null, requestId: AUDIT_REQUEST_ID },
        tx,
      );
    });
    io.out(`${email.data} is now an admin. Their existing sessions were ended.`);
    return 0;
  }

  const firstName = values['first-name']?.trim() ?? '';
  const lastName = values['last-name']?.trim() ?? '';
  if (firstName === '' || lastName === '') {
    io.error(`--first-name and --last-name are required for a new user.\n\n${USAGE}`);
    return 2;
  }

  const secret = await readNewSecret(io, values['password-stdin']);
  if (typeof secret === 'number') return secret;
  if (!newPasswordSchema.safeParse(secret).success) {
    io.error('The password must be 8 to 128 characters long.');
    return 1;
  }
  if (await deps.breachedPasswords.isBreached(secret)) {
    io.error('This password has appeared in a data breach. Choose another one.');
    return 1;
  }

  const passwordHash = await hashPassword(secret);
  await deps.db.transaction(async (tx) => {
    const [user] = await tx
      .insert(users)
      .values({ email: email.data, passwordHash, firstName, lastName, role: 'admin' })
      .returning({ id: users.id });
    if (user === undefined) throw new Error('User insert returned no row');
    await audit.record(
      {
        action: 'user.admin_created',
        entityType: 'user',
        entityId: user.id,
        changes: { role: { from: null, to: 'admin' } },
      },
      { actorId: null, requestId: AUDIT_REQUEST_ID },
      tx,
    );
  });
  io.out(`Admin ${email.data} created. Sign in to the admin app with this email.`);
  return 0;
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
