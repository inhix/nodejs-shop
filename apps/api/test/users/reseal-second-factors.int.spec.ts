import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { configSchema, parseSecondFactorKeys } from '../../src/config/config.js';
import { TokenSealer } from '../../src/platform/sealed-token.js';
import { resealSecondFactors } from '../../src/users/reseal-second-factors-command.js';
import { secretContext } from '../../src/users/second-factor-secret.js';
import { secondFactors, users } from '../../src/users/users.schema.js';
import { fakeIo } from '../support/command-io.js';
import { createTestDatabase, waitForLockWait } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

const [OLD, NEW, LOST] = [Buffer.alloc(32, 1), Buffer.alloc(32, 2), Buffer.alloc(32, 3)];

describe('reseal-second-factors (real Postgres, #477 V7)', () => {
  let database: MigratedDatabase;
  let counter = 0;

  beforeAll(async () => {
    database = await createTestDatabase();
  });
  afterAll(async () => {
    await database.stop();
  });
  beforeEach(async () => {
    await database.db.delete(users);
  });

  /** A staff member whose secrets (active, and of a new set-up) are sealed with these keys. */
  async function person(active: Buffer | null, pending: Buffer | null = null) {
    counter += 1;
    const email = `staff${String(counter)}@example.com`;
    const [user] = await database.db
      .insert(users)
      .values({ email, passwordHash: 'x', firstName: 'Олег', lastName: 'Бондар', role: 'staff' })
      .returning({ id: users.id });
    if (user === undefined) throw new Error('No user inserted');
    const seal = (key: Buffer | null, secret: string) =>
      key && new TokenSealer(key).seal(secret, secretContext(user.id));
    await database.db.insert(secondFactors).values({
      userId: user.id,
      secretSealed: seal(active, 'active'),
      pendingSecretSealed: seal(pending, 'pending'),
      lastUsedStep: active && 7,
    });
    return { id: user.id, email };
  }

  async function row(userId: string) {
    const [factor] = await database.db
      .select()
      .from(secondFactors)
      .where(eq(secondFactors.userId, userId));
    return factor;
  }

  /** What the API reads once only the new key is left. */
  async function opened(userId: string) {
    const factor = await row(userId);
    const open = (sealed: string | null | undefined) =>
      new TokenSealer(NEW).open(sealed ?? '', secretContext(userId));
    return [open(factor?.secretSealed), open(factor?.pendingSecretSealed)];
  }

  async function run(argv: string[] = []) {
    const { io, out, errors } = fakeIo({ interactive: false });
    const code = await resealSecondFactors(argv, io, database.db, new TokenSealer(NEW, [OLD]));
    return { code, out: out.join('\n'), errors: errors.join('\n') };
  }

  it('moves every secret to the current key, and leaves those that use it', async () => {
    const [both, started, current] = [
      await person(OLD, OLD),
      await person(null, OLD),
      await person(NEW),
    ];
    const before = await row(current.id);

    const { code, out } = await run();

    expect(code).toBe(0);
    expect(out).toContain('2 moved to the current key, of 3.');
    expect(out).toContain('SECOND_FACTOR_KEY_PREVIOUS can be removed');
    expect(await opened(both.id)).toEqual(['active', 'pending']);
    // A used code must not work again.
    expect((await row(both.id))?.lastUsedStep).toBe(7);
    expect(await opened(started.id)).toEqual([undefined, 'pending']);
    expect(await row(current.id)).toEqual(before);
    expect((await run()).out).toContain('0 moved');
  });

  it('names who neither key can open, moves the others and changes nothing of theirs', async () => {
    const [lost, fine] = [await person(LOST), await person(OLD)];
    const before = await row(lost.id);

    const { code, out, errors } = await run();

    expect(code).toBe(1);
    expect(out).not.toContain('can be removed');
    expect(errors).toContain(lost.email);
    expect(errors).not.toContain(fine.email);
    expect(await row(lost.id)).toEqual(before);
    expect(await opened(fine.id)).toEqual(['active', undefined]);
  });

  it('does not mind an unfinished set-up that no key opens', async () => {
    const { id } = await person(OLD, LOST);
    expect((await run()).code).toBe(0);
    expect(await opened(id)).toEqual(['active', undefined]);
  });

  it('waits for a set-up being confirmed, and does not bring the old secret back', async () => {
    const { id } = await person(OLD);
    const replaced = new TokenSealer(NEW).seal('replaced', secretContext(id));
    const other = await database.pool.connect();
    try {
      await other.query('BEGIN');
      await other.query('UPDATE second_factors SET secret_sealed = $1 WHERE user_id = $2', [
        replaced,
        id,
      ]);
      const running = run();
      await waitForLockWait(database.pool);
      await other.query('COMMIT');
      expect((await running).code).toBe(0);
    } finally {
      await other.query('ROLLBACK');
      other.release();
    }
    expect((await row(id))?.secretSealed).toBe(replaced);
  });

  it('takes no arguments', async () => {
    const { id } = await person(OLD);
    const before = await row(id);
    expect((await run(['--email', 'a@example.com'])).code).toBe(2);
    expect(await row(id)).toEqual(before);
  });

  it('never runs with a missing key or the public development key', () => {
    const DEVELOPMENT = configSchema.shape.SECOND_FACTOR_KEY.parse(undefined);
    expect(() => parseSecondFactorKeys({})).toThrow('SECOND_FACTOR_KEY');
    expect(() => parseSecondFactorKeys({ SECOND_FACTOR_KEY: DEVELOPMENT })).toThrow(
      'SECOND_FACTOR_KEY',
    );
    expect(parseSecondFactorKeys({ SECOND_FACTOR_KEY: NEW.toString('base64') })).toEqual({
      SECOND_FACTOR_KEY: NEW.toString('base64'),
    });
  });
});
