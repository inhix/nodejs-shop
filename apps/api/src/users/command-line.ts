/** What the operator's commands share (`create-admin`, `reset-second-factor`): never HTTP (#66). */
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { text } from 'node:stream/consumers';

import { ConfigValidationError, parseMigrationConfig } from '../config/config.js';
import { createPool } from '../database/database.module.js';
import { createDatabase } from '../database/drizzle.js';
import type { Database } from '../database/drizzle.js';
import { describeError } from '../logging/error-serializer.js';

export interface CommandIo {
  /** True when a person is at the terminal; otherwise nothing can be asked. */
  readonly interactive: boolean;
  prompt(question: string, options: { readonly hidden: boolean }): Promise<string>;
  /** Everything piped to stdin (`--password-stdin`). */
  readStdin(): Promise<string>;
  out(line: string): void;
  error(line: string): void;
}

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

const io: CommandIo = {
  interactive: process.stdin.isTTY,
  prompt,
  readStdin: () => text(process.stdin),
  out: (line) => process.stdout.write(`${line}\n`),
  error: (line) => process.stderr.write(`${line}\n`),
};

/** Runs a command against `DATABASE_URL` and returns its exit code. */
export async function runCommand(
  name: string,
  command: (argv: readonly string[], io: CommandIo, db: Database) => Promise<number>,
): Promise<number> {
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
    return await command(process.argv.slice(2), io, createDatabase(pool));
  } catch (error) {
    // Not a crash dump: a failed query's error would print the values it was sent.
    io.error(`${name} failed: ${describeError(error)}`);
    return 1;
  } finally {
    await pool.end();
  }
}
