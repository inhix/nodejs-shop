import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { auditLog } from '../../src/platform/audit/audit.schema.js';
import { createAdmin } from '../../src/users/admin-bootstrap.js';
import type { BootstrapIo } from '../../src/users/admin-bootstrap.js';
import type { BreachedPasswordChecker } from '../../src/users/breached-passwords.js';
import { hashPassword, verifyPassword } from '../../src/users/password.js';
import { newSessionToken, hashSessionToken } from '../../src/users/session-policy.js';
import { sessions, users } from '../../src/users/users.schema.js';
import { startMigratedDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

const SECRET = 'a long admin passphrase';
/** The password an existing account had before the operator promoted it. */
const THEIRS = 'whoever signed up first';
const BREACHED = 'known breached passphrase';

/** A terminal with scripted answers, recording what the command printed. */
function fakeIo(options: { interactive: boolean; answers?: string[]; stdin?: string }) {
  const answers = [...(options.answers ?? [])];
  const out: string[] = [];
  const errors: string[] = [];
  const prompts: { question: string; hidden: boolean }[] = [];
  const io: BootstrapIo = {
    interactive: options.interactive,
    prompt: (question, { hidden }) => {
      prompts.push({ question, hidden });
      return Promise.resolve(answers.shift() ?? '');
    },
    readStdin: () => Promise.resolve(options.stdin ?? ''),
    out: (line) => out.push(line),
    error: (line) => errors.push(line),
  };
  return { io, out, errors, prompts };
}

const breachedPasswords: BreachedPasswordChecker = {
  check: (candidate) => Promise.resolve(candidate === BREACHED ? 'breached' : 'not_breached'),
};

describe('create-admin (real Postgres)', () => {
  let database: MigratedDatabase;
  let counter = 0;

  beforeAll(async () => {
    database = await startMigratedDatabase();
  });

  afterAll(async () => {
    await database.stop();
  });

  function email(): string {
    counter += 1;
    return `owner${String(counter)}@example.com`;
  }

  function run(argv: string[], io: BootstrapIo, checker = breachedPasswords) {
    return createAdmin(argv, io, { db: database.db, breachedPasswords: checker });
  }

  /**
   * A breach checker that also runs `meanwhile` once. The check runs after create-admin's first
   * look at the user and before its transaction: the moment a racing change would land.
   */
  function checkerThatAlso(meanwhile: () => Promise<unknown>): BreachedPasswordChecker {
    let done = false;
    return {
      check: async (candidate) => {
        if (!done) {
          done = true;
          await meanwhile();
        }
        return candidate === BREACHED ? 'breached' : 'not_breached';
      },
    };
  }

  async function userByEmail(address: string) {
    const [user] = await database.db.select().from(users).where(eq(users.email, address));
    return user;
  }

  const names = ['--first-name', 'Олег', '--last-name', 'Бондар'];

  it('creates an admin from a password piped to stdin, and audits it', async () => {
    const address = email();
    const { io, out } = fakeIo({ interactive: false, stdin: `${SECRET}\n` });
    expect(await run(['--email', address, ...names, '--password-stdin'], io)).toBe(0);
    const user = await userByEmail(address);
    expect(user?.role).toBe('admin');
    // Created or promoted by the operator on the server: verified (#267).
    expect(user?.emailVerifiedAt).toBeInstanceOf(Date);
    expect(await verifyPassword(user?.passwordHash ?? '', SECRET)).toBe(true);
    expect(out.join('\n')).toContain('created');
    const [entry] = await database.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, user?.id ?? ''));
    expect(entry).toMatchObject({
      actorId: null,
      action: 'user.admin_created',
      requestId: 'cli:create-admin',
    });
  });

  it('asks for the password twice, without echo, at a terminal', async () => {
    const address = email();
    const { io, prompts } = fakeIo({ interactive: true, answers: [SECRET, SECRET] });
    expect(await run(['--email', address, ...names], io)).toBe(0);
    expect(prompts.map((prompt) => prompt.hidden)).toEqual([true, true]);
    expect((await userByEmail(address))?.role).toBe('admin');
  });

  it.each([
    ['the passwords differ', { interactive: true, answers: [SECRET, 'something else'] }, []],
    ['the password is too short', { interactive: false, stdin: 'short' }, ['--password-stdin']],
    ['the password is breached', { interactive: false, stdin: BREACHED }, ['--password-stdin']],
  ])('refuses when %s, creating nothing', async (_case, ioOptions, flags) => {
    const address = email();
    const { io, errors } = fakeIo(ioOptions);
    expect(await run(['--email', address, ...names, ...flags], io)).toBe(1);
    expect(errors).toHaveLength(1);
    expect(await userByEmail(address)).toBeUndefined();
  });

  it.each([
    ['no email', []],
    ['an invalid email', ['--email', 'not-an-email']],
    ['an unknown option', ['--email', 'x@example.com', '--password', 'leaked-in-history']],
    ['no names for a new user', ['--email', 'new@example.com', '--password-stdin']],
    [
      'a name over 100 characters',
      [
        '--email',
        'new@example.com',
        '--first-name',
        'Я'.repeat(101),
        '--last-name',
        'Б',
        '--password-stdin',
      ],
    ],
  ])('answers wrong usage (%s) with exit code 2', async (_case, argv) => {
    const { io } = fakeIo({ interactive: false, stdin: SECRET });
    expect(await run(argv, io)).toBe(2);
  });

  it('stops cleanly when someone signs up with the email while it runs', async () => {
    const address = email();
    const checker = checkerThatAlso(() =>
      database.db.insert(users).values({
        email: address,
        passwordHash: 'not used',
        firstName: 'Stranger',
        lastName: 'Signup',
      }),
    );
    const { io, errors } = fakeIo({ interactive: false, stdin: SECRET });
    expect(await run(['--email', address, ...names, '--password-stdin'], io, checker)).toBe(1);
    expect(errors.join('\n')).toContain('run create-admin again');
    expect((await userByEmail(address))?.role).toBe('customer');
  });

  // Unlike sign-up, which fails open: an operator can retry, and this is the strongest account.
  it('refuses, changing nothing, while the breach check cannot run (#145)', async () => {
    const address = email();
    const { io, errors } = fakeIo({ interactive: false, stdin: `${SECRET}\n` });
    const unavailable: BreachedPasswordChecker = { check: () => Promise.resolve('unavailable') };
    expect(await run(['--email', address, ...names, '--password-stdin'], io, unavailable)).toBe(1);
    expect(errors.join('\n')).toContain('try again later');
    expect(await userByEmail(address)).toBeUndefined();
  });

  it('needs a terminal or --password-stdin for a new user', async () => {
    const { io, errors } = fakeIo({ interactive: false });
    expect(await run(['--email', email(), ...names], io)).toBe(2);
    expect(errors.join('\n')).toContain('--password-stdin');
  });

  describe('an existing user', () => {
    async function customerWithSession(address: string): Promise<string> {
      const [user] = await database.db
        .insert(users)
        .values({
          email: address,
          passwordHash: await hashPassword(THEIRS),
          firstName: 'Існуючий',
          lastName: 'Клієнт',
        })
        .returning({ id: users.id });
      if (user === undefined) throw new Error('No user inserted');
      await database.db.insert(sessions).values({
        tokenHash: hashSessionToken(newSessionToken()),
        userId: user.id,
        expiresAt: new Date(Date.now() + 86_400_000),
      });
      return user.id;
    }

    it('is promoted with --yes and a new password, its sessions ended, all audited', async () => {
      const address = email();
      const id = await customerWithSession(address);
      const { io } = fakeIo({ interactive: false, stdin: `${SECRET}\n` });
      expect(await run(['--email', address, '--yes', '--password-stdin'], io)).toBe(0);
      const user = await userByEmail(address);
      expect(user?.role).toBe('admin');
      // Created or promoted by the operator on the server: verified (#267).
      expect(user?.emailVerifiedAt).toBeInstanceOf(Date);
      expect(await database.db.select().from(sessions).where(eq(sessions.userId, id))).toEqual([]);
      const entries = await database.db.select().from(auditLog).where(eq(auditLog.entityId, id));
      expect(entries.map((entry) => [entry.action, entry.changes])).toEqual([
        ['user.role_changed', { role: { from: 'customer', to: 'admin' } }],
        ['user.password_replaced', {}],
      ]);
    });

    it('never keeps the password of whoever registered the email first (#93)', async () => {
      // Sign-up is public and emails are not verified yet: the account may be a stranger's.
      const address = email();
      await customerWithSession(address);
      const { io } = fakeIo({ interactive: false, stdin: SECRET });
      expect(await run(['--email', address, '--yes', '--password-stdin'], io)).toBe(0);
      const user = await userByEmail(address);
      expect(await verifyPassword(user?.passwordHash ?? '', THEIRS)).toBe(false);
      expect(await verifyPassword(user?.passwordHash ?? '', SECRET)).toBe(true);
    });

    it('is not promoted without a new password when nobody can be asked for one', async () => {
      const address = email();
      await customerWithSession(address);
      const { io, errors } = fakeIo({ interactive: false });
      expect(await run(['--email', address, '--yes'], io)).toBe(2);
      expect(errors.join('\n')).toContain('--password-stdin');
      const user = await userByEmail(address);
      expect(user?.role).toBe('customer');
      expect(await verifyPassword(user?.passwordHash ?? '', THEIRS)).toBe(true);
    });

    it('is promoted after a "y" and a new password at the terminal, left alone otherwise', async () => {
      const yes = email();
      await customerWithSession(yes);
      const terminal = fakeIo({ interactive: true, answers: ['y', SECRET, SECRET] });
      expect(await run(['--email', yes], terminal.io)).toBe(0);
      expect(terminal.prompts.map((prompt) => prompt.hidden)).toEqual([false, true, true]);
      expect((await userByEmail(yes))?.role).toBe('admin');

      const no = email();
      await customerWithSession(no);
      expect(await run(['--email', no], fakeIo({ interactive: true, answers: [''] }).io)).toBe(1);
      expect((await userByEmail(no))?.role).toBe('customer');
    });

    it('is not promoted without confirmation when nobody can be asked', async () => {
      const address = email();
      await customerWithSession(address);
      expect(await run(['--email', address], fakeIo({ interactive: false }).io)).toBe(1);
      expect((await userByEmail(address))?.role).toBe('customer');
    });

    it('audits the role the user really had when it changed while this ran', async () => {
      const address = email();
      const id = await customerWithSession(address);
      // An admin makes them staff through the API at that moment; the operator still wants
      // an admin, and the audit entry must not claim they were a customer.
      const checker = checkerThatAlso(() =>
        database.db.update(users).set({ role: 'staff' }).where(eq(users.id, id)),
      );
      const { io } = fakeIo({ interactive: false, stdin: SECRET });
      expect(await run(['--email', address, '--yes', '--password-stdin'], io, checker)).toBe(0);
      expect((await userByEmail(address))?.role).toBe('admin');
      const [entry] = await database.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.entityId, id))
        .limit(1);
      expect(entry?.changes).toEqual({ role: { from: 'staff', to: 'admin' } });
    });

    it('stops, changing nothing, when the user became an admin while this ran', async () => {
      const address = email();
      const id = await customerWithSession(address);
      const checker = checkerThatAlso(() =>
        database.db.update(users).set({ role: 'admin' }).where(eq(users.id, id)),
      );
      const { io, errors } = fakeIo({ interactive: false, stdin: SECRET });
      expect(await run(['--email', address, '--yes', '--password-stdin'], io, checker)).toBe(1);
      expect(errors.join('\n')).toContain('run create-admin again');
      const user = await userByEmail(address);
      expect(await verifyPassword(user?.passwordHash ?? '', THEIRS)).toBe(true);
    });

    it('is left as it is when already an admin', async () => {
      const address = email();
      const { io } = fakeIo({ interactive: false, stdin: SECRET });
      await run(['--email', address, ...names, '--password-stdin'], io);
      const again = fakeIo({ interactive: false });
      expect(await run(['--email', address], again.io)).toBe(0);
      expect(again.out.join('\n')).toContain('already an admin');
    });
  });
});
