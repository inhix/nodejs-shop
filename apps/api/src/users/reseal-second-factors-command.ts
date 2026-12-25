import { eq } from 'drizzle-orm';

import type { Database } from '../database/drizzle.js';
import type { TokenSealer } from '../platform/sealed-token.js';
import type { CommandIo } from './command-line.js';
import { secretContext } from './second-factor-secret.js';
import { secondFactors, users } from './users.schema.js';

const USAGE = `Encrypt every authenticator secret with the current SECOND_FACTOR_KEY.

Usage: pnpm --filter @shop/api reseal-second-factors

Run it with the API's own environment, once every instance has the new key and
SECOND_FACTOR_KEY_PREVIOUS holds the old one. Afterwards the old key can be removed.
`;

/**
 * Finishes a change of SECOND_FACTOR_KEY (ADR 0037, #477 V7): secrets move over as staff enter
 * codes, but nobody can wait for the last person. Safe to run again. Exit codes: 0 every secret
 * uses the current key, 1 some cannot be opened, 2 wrong usage.
 */
export async function resealSecondFactors(
  argv: readonly string[],
  io: CommandIo,
  db: Database,
  sealer: TokenSealer,
): Promise<number> {
  if (argv.length > 0) {
    io.error(USAGE);
    return 2;
  }
  const people = await db
    .select({ id: secondFactors.id, userId: users.id, email: users.email })
    .from(secondFactors)
    .innerJoin(users, eq(users.id, secondFactors.userId))
    .orderBy(users.email);
  const lost: string[] = [];
  let moved = 0;
  for (const person of people) {
    const result = await resealOne(person, db, sealer);
    if (result === 'moved') moved += 1;
    if (result === 'unreadable') lost.push(person.email);
  }
  io.out(`${String(moved)} moved to the current key, of ${String(people.length)}.`);
  if (lost.length === 0) {
    io.out('Every secret opens with SECOND_FACTOR_KEY: SECOND_FACTOR_KEY_PREVIOUS can be removed.');
    return 0;
  }
  io.error(
    `Neither key opens the secret of:\n${lost.map((email) => `  ${email}\n`).join('')}` +
      'Keep the previous key and check that it is the right one. If it is lost, they sign in with a\n' +
      'recovery code and move to a new phone, or have their second factor reset.',
  );
  return 1;
}

/** One short transaction each: the row lock lets a code being checked right now finish first. */
async function resealOne(
  { id, userId }: { readonly id: string; readonly userId: string },
  db: Database,
  sealer: TokenSealer,
): Promise<'moved' | 'current' | 'unreadable'> {
  return db.transaction(async (tx) => {
    const [factor] = await tx
      .select()
      .from(secondFactors)
      .where(eq(secondFactors.id, id))
      .for('update');
    // Removed meanwhile.
    if (factor === undefined) return 'current';
    const { secretSealed, pendingSecretSealed } = factor;
    const reseal = (sealed: string | null): string | null | undefined => {
      if (sealed === null || sealer.usesCurrentKey(sealed)) return sealed;
      const secret = sealer.open(sealed, secretContext(userId));
      return secret === undefined ? undefined : sealer.seal(secret, secretContext(userId));
    };
    const secret = reseal(secretSealed);
    if (secret === undefined) return 'unreadable';
    // A set-up nobody finished is simply started again, so one that does not open stays.
    const pending = reseal(pendingSecretSealed) ?? pendingSecretSealed;
    if (secret === secretSealed && pending === pendingSecretSealed) return 'current';
    await tx
      .update(secondFactors)
      .set({ secretSealed: secret, pendingSecretSealed: pending })
      .where(eq(secondFactors.id, id));
    return 'moved';
  });
}
