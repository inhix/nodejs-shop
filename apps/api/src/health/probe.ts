import { setTimeout } from 'node:timers/promises';

import type { CheckStatus, Readiness, ReadinessChecks } from '@shop/contracts';

/** The contract's statuses, plus `unavailable`, which the API answers with a 503 problem. */
export type ReadinessStatus = Readiness['status'] | 'unavailable';

/** Runs `check` with a time limit. Any error or timeout counts as down. */
export async function probe(
  check: () => Promise<unknown>,
  timeoutMs: number,
): Promise<CheckStatus> {
  const timer = new AbortController();
  const timeout = setTimeout(timeoutMs, undefined, { signal: timer.signal }).then(() => {
    throw new Error(`Check timed out after ${String(timeoutMs)} ms`);
  });
  // Aborting the timer rejects `timeout`. If `check` throws before the race starts, nothing
  // else handles that rejection, and an unhandled rejection ends the process (#120, E9).
  timeout.catch(() => undefined);
  try {
    await Promise.race([check(), timeout]);
    return 'up';
  } catch {
    return 'down';
  } finally {
    timer.abort();
  }
}

/**
 * Postgres is required to serve traffic. Redis is not: without it the shop is degraded but
 * checkout keeps working, so the instance stays in the load balancer.
 */
export function readinessStatus(checks: ReadinessChecks): ReadinessStatus {
  if (checks.postgres === 'down') return 'unavailable';
  if (checks.redis === 'down') return 'degraded';
  return 'ok';
}

/** Runs `check` at most once per `ms`; whoever asks in between gets the same result. */
export function reuseFor<T>(ms: number, check: () => Promise<T>): () => Promise<T> {
  let recent: { readonly until: number; readonly result: Promise<T> } | undefined;
  return () => {
    const now = Date.now();
    if (recent === undefined || recent.until <= now) recent = { until: now + ms, result: check() };
    return recent.result;
  };
}
