/**
 * `pnpm --filter @shop/api create-admin --email <email> ...` (docs/runbooks/first-admin.md).
 * Never imported by the app: staff accounts are never created over HTTP (#66).
 */
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { text } from 'node:stream/consumers';

import { ConfigValidationError, parseMigrationConfig } from '../config/config.js';
import { createPool } from '../database/database.module.js';
import { createDatabase } from '../database/drizzle.js';
import { createAdmin } from './admin-bootstrap.js';
import type { BootstrapIo } from './admin-bootstrap.js';
import { HibpPasswordChecker } from './breached-passwords.js';
import { describeError } from '../logging/error-serializer.js';

/** Asks a question on the terminal; with `hidden`, typed characters are not echoed. */
async function prompt(question: string, { hidden }: { readonly hidden: boolean }) {
  let muted = false;
  const output = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      if (!muted) process.stdout.write(chunk);
      callback();
    },
  });
  const rl = createInterface({ input: process.stdin, output, terminal: true });
  try {
    const answer = rl.question(question);
    // The question is written by now; from here on, only the typed characters would be.
    muted = hidden;
    const result = await answer;
    if (hidden) process.stdout.write('\n');
    return result;
  } finally {
    rl.close();
  }
}

const io: BootstrapIo = {
  interactive: process.stdin.isTTY,
  prompt,
  readStdin: () => text(process.stdin),
  out: (line) => process.stdout.write(`${line}\n`),
  error: (line) => process.stderr.write(`${line}\n`),
};

async function main(): Promise<number> {
  let config;
  try {
    config = parseMigrationConfig(process.env);
  } catch (error) {
    if (!(error instanceof ConfigValidationError)) throw error;
    process.stderr.write(`${error.message}\n`);
    return 2;
  }
  const pool = createPool(config.DATABASE_URL);
  try {
    return await createAdmin(process.argv.slice(2), io, {
      db: createDatabase(pool),
      breachedPasswords: new HibpPasswordChecker(),
    });
  } catch (error) {
    // Not a crash dump: a failed query's error would print the values it was sent.
    io.error(`create-admin failed: ${describeError(error)}`);
    return 1;
  } finally {
    await pool.end();
  }
}

process.exitCode = await main();
