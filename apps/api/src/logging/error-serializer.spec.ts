import { DrizzleQueryError } from 'drizzle-orm';
import { DatabaseError } from 'pg';
import { stdSerializers } from 'pino';
import { describe, expect, it } from 'vitest';

import { describeError, serializeError } from './error-serializer.js';

const QUERY = 'insert into "users" ("email", "password_hash") values ($1, $2)';
const EMAIL = 'someone@example.com';
const HASH = '$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$aGFzaA';

function failedInsert(): DrizzleQueryError {
  const postgres = new DatabaseError(
    'duplicate key value violates unique constraint "users_email_unique"',
    0,
    'error',
  );
  Object.assign(postgres, {
    code: '23505',
    severity: 'ERROR',
    table: 'users',
    constraint: 'users_email_unique',
    detail: `Key (email)=(${EMAIL}) already exists.`,
    where: `values ${EMAIL}`,
    hint: `try another than ${EMAIL}`,
  });
  return new DrizzleQueryError(QUERY, [EMAIL, HASH], postgres);
}

/** Everything pino would write for the error. */
function written(value: unknown): string {
  return JSON.stringify(serializeError(value));
}

describe('serializeError', () => {
  it('keeps the SQL, the Postgres code and constraint, and drops the values', () => {
    const serialized = serializeError(failedInsert()) as Record<string, unknown>;
    expect(serialized).toMatchObject({
      type: 'DrizzleQueryError',
      query: QUERY,
      // pino appends each cause's message after ": ".
      message: `Failed query: ${QUERY}: duplicate key value violates unique constraint "users_email_unique"`,
      code: '23505',
      constraint: 'users_email_unique',
      table: 'users',
    });
    expect(serialized.stack).toContain('caused by:');
    const output = written(failedInsert());
    expect(output).not.toContain(EMAIL);
    expect(output).not.toContain(HASH);
    expect(output).not.toContain('params');
    expect(output).not.toContain('detail');
  });

  it("starts again from the original when given pino's own serialization (pino-http does that)", () => {
    const error = failedInsert();
    const output = written(stdSerializers.err(error));
    expect(output).toBe(written(error));
    expect(output).not.toContain(EMAIL);
  });

  it('cleans query errors anywhere in the cause chain', () => {
    const wrapped = new Error('Could not create the account', { cause: failedInsert() });
    const serialized = serializeError(wrapped) as { message: string; stack: string };
    expect(serialized.message).toBe(
      `Could not create the account: Failed query: ${QUERY}: duplicate key value violates unique constraint "users_email_unique"`,
    );
    expect(serialized.stack).toContain(`caused by: Error: Failed query: ${QUERY}\n`);
    const output = written(wrapped);
    expect(output).not.toContain(EMAIL);
    expect(output).not.toContain(HASH);
  });

  it('leaves other errors and their fields as they are', () => {
    const error = Object.assign(new TypeError('Cannot read properties of undefined'), {
      statusCode: 502,
    });
    expect(serializeError(error)).toMatchObject({
      type: 'TypeError',
      message: 'Cannot read properties of undefined',
      statusCode: 502,
    });
    expect(serializeError('not an error')).toBe('not an error');
  });

  it('stops at a deep or circular cause chain', () => {
    const first = new Error('first');
    const second = new Error('second', { cause: first });
    first.cause = second;
    expect(() => written(first)).not.toThrow();
  });
});

describe('describeError', () => {
  it('gives a command-line tool one clean message with its causes', () => {
    expect(describeError(failedInsert())).toBe(
      `Failed query: ${QUERY}\ncaused by: duplicate key value violates unique constraint "users_email_unique"`,
    );
    expect(describeError('plain')).toBe('plain');
  });
});
