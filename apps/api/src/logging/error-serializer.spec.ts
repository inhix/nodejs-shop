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

  it('drops the message of causes beyond the depth limit, which could hold values (#100)', () => {
    let deep: Error = failedInsert();
    for (let level = 0; level < 8; level += 1)
      deep = new Error(`level ${String(level)}`, { cause: deep });
    const output = written(deep);
    expect(output).not.toContain(EMAIL);
    expect(output).not.toContain(HASH);
    expect(output).toContain('cause not logged: too deep');
  });

  it('masks values that Postgres quotes in its messages, keeping the names it quotes', () => {
    const quoting = (message: string) =>
      Object.assign(new DatabaseError(message, 0, 'error'), { code: '22P02' });
    const cases = [
      [
        'invalid input syntax for type uuid: "someone@example.com"',
        'invalid input syntax for type uuid: "…"',
      ],
      [
        'value "3000000000" is out of range for type integer',
        'value "…" is out of range for type integer',
      ],
      ['invalid input value for enum role: "superuser"', 'invalid input value for enum role: "…"'],
      [
        'new row for relation "users" violates check constraint "users_role_valid"',
        'new row for relation "users" violates check constraint "users_role_valid"',
      ],
    ] as const;
    for (const [message, logged] of cases) {
      expect((serializeError(quoting(message)) as { message: string }).message).toBe(logged);
    }
  });

  it("unwraps only pino's own form, not any error with a `raw` field", () => {
    const providerError = Object.assign(new Error('Provider answered 502'), {
      raw: '<html>upstream body</html>',
    });
    expect(serializeError(providerError)).toMatchObject({
      type: 'Error',
      message: 'Provider answered 502',
    });
    // Some libraries keep the underlying error under `raw`: the outer error is what was thrown.
    const wrapping = Object.assign(new TypeError('Payment provider failed'), {
      raw: new Error('socket hang up'),
    });
    expect(serializeError(wrapping)).toMatchObject({
      type: 'TypeError',
      message: 'Payment provider failed',
    });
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
