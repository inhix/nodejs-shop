import { eq } from 'drizzle-orm';

import type { Database } from '../../src/database/drizzle.js';
import { hashSessionToken } from '../../src/users/session-policy.js';
import { secondFactors, sessions, users } from '../../src/users/users.schema.js';

/**
 * Staff routes need a second factor (ADR 0037). Gives the session's staff or admin account one and
 * marks the session as past it, without the real set-up, which `second-factor.int.spec.ts` tests.
 * A customer's session is left as it is. Returns the token.
 */
export async function pastSecondFactor(db: Database, token: string): Promise<string> {
  const ofToken = eq(sessions.tokenHash, hashSessionToken(token));
  const [user] = await db
    .select({ id: users.id, role: users.role })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(ofToken);
  if (user === undefined) throw new Error('No such session');
  if (user.role === 'customer') return token;
  await db
    .insert(secondFactors)
    .values({ userId: user.id, secretSealed: 'not a real secret', lastUsedStep: 1 })
    .onConflictDoNothing();
  await db.update(sessions).set({ secondFactorPassedAt: new Date() }).where(ofToken);
  return token;
}
