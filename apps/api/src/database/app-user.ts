import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';

import { sql } from 'drizzle-orm';

import type { Database } from './drizzle.js';

/** Rows of these are never changed or removed; triggers in the migrations refuse it for everyone. */
export const APPEND_ONLY_TABLES = ['audit_log', 'order_status_history'] as const;

/** Postgres' own default. The password is long and random, so more rounds would add nothing. */
const SCRAM_ITERATIONS = 4096;

export interface AppUser {
  readonly name: string;
  readonly password: string;
}

/** The user cannot be made as asked; the message says why and holds no secret. */
export class AppUserError extends Error {
  override readonly name = 'AppUserError';
}

/**
 * Creates the database user of the API and the worker, or gives an existing one a new password
 * (#589, step 8d). It reads and changes rows, but cannot create, change, empty or remove a table,
 * so someone who gets into the API cannot either. `db` is connected as the owner of the tables,
 * after the first migration. Tables of later migrations get the same rights by themselves, as long
 * as the same owner runs them. Safe to run again.
 */
export async function setUpAppUser(db: Database, user: AppUser): Promise<void> {
  // A password with other characters would need Unicode preparation (RFC 4013) before hashing.
  if (!/^[\x21-\x7e]{16,}$/.test(user.password)) {
    throw new AppUserError('The password needs at least 16 characters, plain ASCII, no spaces');
  }
  const name = sql.identifier(user.name);
  await db.transaction(async (tx) => {
    const { rows } = await tx.execute<{ owner: string; migrated: boolean; exists: boolean }>(sql`
      SELECT current_user AS owner,
        to_regclass('public.audit_log') IS NOT NULL AS migrated,
        EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${user.name}) AS "exists"`);
    const [state] = rows;
    if (state?.owner === user.name) {
      throw new AppUserError('The owner of the tables and the user of the API must be two users');
    }
    if (state?.migrated !== true) throw new AppUserError('Run the migrations first');

    // Only a hash travels to the server, so the password cannot end up in its log.
    const hash = sql.raw(`'${scramVerifier(user.password)}'`);
    const action = sql.raw(state.exists ? 'ALTER' : 'CREATE');
    await tx.execute(sql`${action} ROLE ${name} LOGIN PASSWORD ${hash}`);

    await tx.execute(sql`GRANT USAGE ON SCHEMA public TO ${name}`);
    await tx.execute(
      sql`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${name}`,
    );
    await tx.execute(
      sql`ALTER DEFAULT PRIVILEGES IN SCHEMA public
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${name}`,
    );
    for (const table of APPEND_ONLY_TABLES) {
      await tx.execute(sql`REVOKE UPDATE, DELETE ON ${sql.identifier(table)} FROM ${name}`);
    }
    await assertLimited(tx, user.name);
  });
}

/** An existing user may have got more rights elsewhere: refuse it instead of trusting it. */
async function assertLimited(db: Pick<Database, 'execute'>, name: string): Promise<void> {
  const { rows } = await db.execute<{ limited: boolean }>(sql`
    SELECT NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
      AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member = pg_roles.oid)
      AND NOT EXISTS (SELECT 1 FROM pg_class WHERE relowner = pg_roles.oid)
      AND NOT has_schema_privilege(rolname, 'public', 'CREATE') AS limited
    FROM pg_roles WHERE rolname = ${name}`);
  if (rows[0]?.limited !== true) {
    throw new AppUserError(`${name} has more rights than the API needs; use a new user`);
  }
}

/** What Postgres stores for a SCRAM-SHA-256 password (RFC 5803). */
function scramVerifier(password: string): string {
  const salt = randomBytes(16);
  const salted = pbkdf2Sync(password, salt, SCRAM_ITERATIONS, 32, 'sha256');
  const hmac = (text: string) => createHmac('sha256', salted).update(text).digest();
  const storedKey = createHash('sha256').update(hmac('Client Key')).digest('base64');
  const serverKey = hmac('Server Key').toString('base64');
  return `SCRAM-SHA-256$${String(SCRAM_ITERATIONS)}:${salt.toString('base64')}$${storedKey}:${serverKey}`;
}
