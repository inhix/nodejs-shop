/**
 * `pnpm --filter @shop/api create-admin --email <email> ...` (docs/runbooks/first-admin.md).
 * Never imported by the app: staff accounts are never created over HTTP (#66).
 */
import { createAdmin } from './admin-bootstrap.js';
import { HibpPasswordChecker } from './breached-passwords.js';
import { runCommand } from './command-line.js';

process.exitCode = await runCommand('create-admin', (argv, io, db) =>
  createAdmin(argv, io, { db, breachedPasswords: new HibpPasswordChecker() }),
);
