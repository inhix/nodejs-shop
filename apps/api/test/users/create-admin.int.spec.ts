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
  isBreached: (candidate) => Promise.resolve(candidate === BREACHED),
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

  function run(argv: string[], io: BootstrapIo) {
    return createAdmin(argv, io, { db: database.db, breachedPasswords });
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
  ])('answers wrong usage (%s) with exit code 2', async (_case, argv) => {
    const { io } = fakeIo({ interactive: false, stdin: SECRET });
    expect(await run(argv, io)).toBe(2);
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
          passwordHash: await hashPassword(SECRET),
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

    it('is promoted with --yes, its sessions ended and the change audited', async () => {
      const address = email();
      const id = await customerWithSession(address);
      const { io } = fakeIo({ interactive: false });
      expect(await run(['--email', address, '--yes'], io)).toBe(0);
      expect((await userByEmail(address))?.role).toBe('admin');
      expect(await database.db.select().from(sessions).where(eq(sessions.userId, id))).toEqual([]);
      const [entry] = await database.db.select().from(auditLog).where(eq(auditLog.entityId, id));
      expect(entry?.changes).toEqual({ role: { from: 'customer', to: 'admin' } });
    });

    it('is promoted after a "y" at the terminal, and left alone otherwise', async () => {
      const yes = email();
      await customerWithSession(yes);
      expect(await run(['--email', yes], fakeIo({ interactive: true, answers: ['y'] }).io)).toBe(0);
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
