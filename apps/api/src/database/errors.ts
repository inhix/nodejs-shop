const UNIQUE_VIOLATION = '23505';

/**
 * True when a query failed on the named unique constraint. Drizzle wraps the driver's error
 * in `cause`; plain `pg` queries throw it directly.
 */
export function isUniqueViolation(error: unknown, constraint: string): boolean {
  const cause: unknown = error instanceof Error && error.cause !== undefined ? error.cause : error;
  return (
    cause !== null &&
    typeof cause === 'object' &&
    'code' in cause &&
    cause.code === UNIQUE_VIOLATION &&
    'constraint' in cause &&
    cause.constraint === constraint
  );
}

/**
 * `lock_not_available` (lock_timeout), `query_canceled` (statement_timeout) and `deadlock_detected`:
 * a staff edit and a checkout lock the same product in another order (#484 W2).
 */
const BUSY_CODES = new Set(['55P03', '57014', '40P01']);

/** pg-pool's error when every connection stayed busy for `connectionTimeoutMillis`; it has no code. */
const POOL_FULL_MESSAGE = 'timeout exceeded when trying to connect';

/**
 * True when Postgres gave up on a query because it waited too long for a lock, ran too long
 * (the pool's timeouts, #105) or waited in a deadlock, or when no connection became free in time
 * (#548): the request may succeed if retried shortly.
 */
export function isDatabaseBusy(error: unknown): boolean {
  const cause: unknown = error instanceof Error && error.cause !== undefined ? error.cause : error;
  if (cause instanceof Error && cause.message === POOL_FULL_MESSAGE) return true;
  return (
    cause !== null &&
    typeof cause === 'object' &&
    'code' in cause &&
    typeof cause.code === 'string' &&
    BUSY_CODES.has(cause.code)
  );
}

const FOREIGN_KEY_VIOLATION = '23503';

/** True when a query failed on the named foreign key: the row it points to does not exist. */
export function isForeignKeyViolation(error: unknown, constraint: string): boolean {
  const cause: unknown = error instanceof Error && error.cause !== undefined ? error.cause : error;
  return (
    cause !== null &&
    typeof cause === 'object' &&
    'code' in cause &&
    cause.code === FOREIGN_KEY_VIOLATION &&
    'constraint' in cause &&
    cause.constraint === constraint
  );
}

/**
 * The SQLSTATE when Postgres refused the values themselves, so the same write can never succeed:
 * a bad value (class 22), a broken constraint (23), or one row twice in an upsert (21000).
 */
export function badDataCode(error: unknown): string | undefined {
  const cause: unknown = error instanceof Error && error.cause !== undefined ? error.cause : error;
  if (cause === null || typeof cause !== 'object' || !('code' in cause)) return undefined;
  const { code } = cause;
  return typeof code === 'string' && /^2[123]...$/.test(code) ? code : undefined;
}
