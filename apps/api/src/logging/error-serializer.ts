import { DrizzleQueryError } from 'drizzle-orm';
import { DatabaseError } from 'pg';
import { stdSerializers } from 'pino';

/**
 * Errors as they may be logged (CLAUDE.md: never log secrets or full PII). A failed query's
 * error carries the values it was sent and, from Postgres, values of the row it touched:
 * emails, names, password hashes. Those are dropped; what is needed to debug stays: the SQL
 * text, the Postgres code, constraint, table and column, and the stack.
 */

/** Postgres error fields kept. The rest (`detail`, `where`, `hint`, ...) can quote values. */
const POSTGRES_FIELDS = [
  'code',
  'severity',
  'schema',
  'table',
  'column',
  'dataType',
  'constraint',
  'routine',
] as const;

/** How many causes deep to clean; deeper causes are dropped. */
const MAX_DEPTH = 5;

/**
 * pino's serialized form keeps the original error, not enumerable, under `raw`. Only that
 * form is unwrapped: an error of some library with its own `raw` field stays an error.
 */
function original(value: unknown): unknown {
  if (
    value !== null &&
    typeof value === 'object' &&
    !(value instanceof Error) &&
    'raw' in value &&
    value.raw instanceof Error
  ) {
    return value.raw;
  }
  return value;
}

/**
 * Postgres quotes the value it rejected in some messages (`invalid input syntax for type
 * uuid: "…"`, `value "…" is out of range`). Those values are masked; quoted names (`relation
 * "users"`) stay, since they are what the message is about.
 */
function maskQuotedValues(message: string): string {
  return message.replaceAll(/(:\s*|\bvalue\s+)"(?:[^"\\]|\\.)*"/g, '$1"…"');
}

/** A copy of `error` (same class, so its type is logged) with only the given own fields. */
function copyOf(error: Error, message: string, fields: Record<string, unknown>): Error {
  const copy = Object.create(Object.getPrototypeOf(error) as object) as Error;
  copy.message = message;
  // The stack's first line repeats the original message; replace it there too.
  const stack = error.stack ?? `${error.name}: ${error.message}`;
  copy.stack = stack.includes(error.message)
    ? stack.replace(error.message, () => message)
    : `${error.name}: ${message}`;
  Object.assign(copy, fields);
  return copy;
}

function postgresFields(error: DatabaseError): Record<string, unknown> {
  return Object.fromEntries(
    POSTGRES_FIELDS.filter((field) => error[field] !== undefined).map((field) => [
      field,
      error[field],
    ]),
  );
}

/** `error` and its causes without the values of queries. Non-errors are returned as they are. */
export function withoutQueryValues(error: unknown, depth = 0): unknown {
  if (!(error instanceof Error)) return error;
  // Deeper causes are not inspected, so their message (which may hold values) is dropped.
  if (depth >= MAX_DEPTH) return copyOf(error, '(cause not logged: too deep)', {});
  const cause =
    error.cause === undefined ? {} : { cause: withoutQueryValues(error.cause, depth + 1) };

  if (error instanceof DrizzleQueryError) {
    // pino logs a cause's message but not its fields, so the Postgres code and constraint are
    // lifted onto the query error itself.
    const postgres = error.cause instanceof DatabaseError ? postgresFields(error.cause) : {};
    return copyOf(error, `Failed query: ${error.query}`, {
      query: error.query,
      ...postgres,
      ...cause,
    });
  }
  if (error instanceof DatabaseError) {
    return copyOf(error, maskQuotedValues(error.message), { ...postgresFields(error), ...cause });
  }
  // Any other error keeps its own fields; only its causes are cleaned.
  const own = Object.fromEntries(Object.entries(error).filter(([key]) => key !== 'cause'));
  return copyOf(error, error.message, { ...own, ...cause });
}

/**
 * pino's `err` serializer for every logger in the app. pino-http passes errors through pino's
 * own serializer first, so this also accepts its output and starts again from the original.
 */
export function serializeError(value: unknown): unknown {
  return stdSerializers.err(withoutQueryValues(original(value)) as Error);
}

/** One line for a command-line tool to print when something unexpected fails. */
export function describeError(value: unknown): string {
  const error = withoutQueryValues(value);
  if (!(error instanceof Error)) return String(error);
  const causes: string[] = [];
  let cause: unknown = error.cause;
  while (cause instanceof Error && causes.length < MAX_DEPTH) {
    causes.push(cause.message);
    cause = cause.cause;
  }
  return [error.message, ...causes].join('\ncaused by: ');
}
