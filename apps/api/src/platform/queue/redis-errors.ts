/**
 * Reply codes that say Redis cannot take writes right now, whatever is sent to it: out of memory,
 * still loading, a replica after a failover, scripts lost in a restart. The first word of the
 * reply, as in https://redis.io/docs/latest/develop/reference/protocol-spec/#simple-errors.
 * Anything else, such as `ERR`, may be about the command itself.
 */
const REDIS_TROUBLE: ReadonlySet<string> = new Set([
  'BUSY',
  'CLUSTERDOWN',
  'LOADING',
  'MASTERDOWN',
  'MISCONF',
  'NOAUTH',
  'NOPERM',
  'NOREPLICAS',
  'NOSCRIPT',
  'OOM',
  'READONLY',
  'TRYAGAIN',
  'UNKILLABLE',
  'WRONGPASS',
]);

/** The error itself and, for a failed `MULTI`, each reply in it (node-redis's MultiErrorReply). */
function replyCodes(error: unknown): string[] {
  if (!(error instanceof Error)) return [];
  const replies: unknown[] =
    'replies' in error && Array.isArray(error.replies) ? error.replies : [];
  return [error, ...replies]
    .filter((reply) => reply instanceof Error)
    .map((reply) => reply.message.split(' ', 1)[0] ?? '');
}

/** Redis itself is in trouble (#565): the same command may work later, and no other would now. */
export function isRedisTrouble(error: unknown): boolean {
  return replyCodes(error).some((code) => REDIS_TROUBLE.has(code));
}

/** Redis does not hold a Lua script we asked it to run. */
export function isMissingScript(error: unknown): boolean {
  return replyCodes(error).includes('NOSCRIPT');
}
