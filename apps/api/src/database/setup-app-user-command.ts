import { sql } from 'drizzle-orm';

import type { CommandIo } from '../users/command-line.js';
import { AppUserError, setUpAppUser } from './app-user.js';
import { createPool } from './database.module.js';
import { createDatabase } from './drizzle.js';
import type { Database } from './drizzle.js';

const USAGE = `Create the database user of the API and the worker, or change its password.

Usage: pnpm --filter @shop/api setup-app-user

  DATABASE_URL      the owner of the tables, as for the migrations
  APP_DATABASE_URL  the user to create, with its password: later DATABASE_URL of API and worker

Run the migrations first. Safe to run again.
`;

/** Exit codes: 0 done and proven by a login, 1 refused or failed, 2 wrong usage. */
export async function setupAppUserCommand(
  argv: readonly string[],
  io: Pick<CommandIo, 'out' | 'error'>,
  db: Database,
  appUrl: string | undefined,
): Promise<number> {
  const user = appUserFrom(appUrl);
  if (argv.length > 0 || user === undefined || appUrl === undefined) {
    io.error(USAGE);
    return 2;
  }
  try {
    await setUpAppUser(db, user);
  } catch (error) {
    if (!(error instanceof AppUserError)) throw error;
    io.error(error.message);
    return 1;
  }
  // As the API will: the address, the certificate and the password must all be right.
  const pool = createPool(appUrl);
  try {
    await createDatabase(pool).execute(sql`SELECT 1 FROM audit_log LIMIT 1`);
  } finally {
    await pool.end();
  }
  io.out(`${user.name} is ready: it can log in, and read and change rows only.`);
  return 0;
}

function appUserFrom(url: string | undefined) {
  if (url === undefined || !URL.canParse(url)) return undefined;
  const { protocol, username, password } = new URL(url);
  if (!/^postgres(ql)?:$/.test(protocol) || username === '' || password === '') return undefined;
  return { name: decodeURIComponent(username), password: decodeURIComponent(password) };
}
