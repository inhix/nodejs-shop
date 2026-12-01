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
