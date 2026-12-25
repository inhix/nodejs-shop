import { secretTokenSchema } from '@shop/contracts';
import { createHash, randomBytes } from 'node:crypto';

import type { Role } from '@shop/contracts';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

interface Lifetime {
  /** The session ends after this much inactivity (sliding). */
  readonly idleMs: number;
  /** The session ends this long after login however active it is; `null`: no limit. */
  readonly absoluteMs: number | null;
}

/**
 * ADR 0012: customers 30 days idle; staff 2 hours idle, 12 hours at most. A session is extended
 * only once less than half of its idle window is left (`extendedExpiry`), so the effective idle
 * timeout is between half the window and all of it: 1 to 2 hours for staff, 15 to 30 days for
 * customers, depending on when the last extension happened (#143).
 */
export const SESSION_LIFETIMES: Readonly<Record<Role, Lifetime>> = {
  customer: { idleMs: 30 * DAY_MS, absoluteMs: null },
  staff: { idleMs: 2 * HOUR_MS, absoluteMs: 12 * HOUR_MS },
  admin: { idleMs: 2 * HOUR_MS, absoluteMs: 12 * HOUR_MS },
};

export interface SessionExpiry {
  readonly expiresAt: Date;
  readonly absoluteExpiresAt: Date | null;
}

/**
 * The expiry of a session created now, for a user with this role. `limit`: the absolute limit of
 * the session it replaces, which it may not outlive.
 */
export function initialExpiry(role: Role, now: Date, limit: Date | null = null): SessionExpiry {
  const { idleMs, absoluteMs } = SESSION_LIFETIMES[role];
  const absoluteExpiresAt =
    absoluteMs === null ? limit : cap(new Date(now.getTime() + absoluteMs), limit);
  return { expiresAt: cap(new Date(now.getTime() + idleMs), absoluteExpiresAt), absoluteExpiresAt };
}

/**
 * The new `expiresAt` when less than half of the idle window is left, otherwise `undefined`.
 * Extending only then keeps writes rare: at most every 15 days (customers), every hour (staff).
 */
export function extendedExpiry(role: Role, current: SessionExpiry, now: Date): Date | undefined {
  const { idleMs } = SESSION_LIFETIMES[role];
  if (current.expiresAt.getTime() - now.getTime() >= idleMs / 2) return undefined;
  const extended = cap(new Date(now.getTime() + idleMs), current.absoluteExpiresAt);
  return extended.getTime() > current.expiresAt.getTime() ? extended : undefined;
}

function cap(date: Date, limit: Date | null): Date {
  return limit !== null && limit.getTime() < date.getTime() ? limit : date;
}

/** A new session token: 32 random bytes, base64url (43 characters). */
export function newSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Tokens are looked up by hash; only the hash is stored (ADR 0012). */
export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** The token from `Authorization: Bearer <token>`, or undefined when absent or malformed. */
export function bearerToken(header: string | undefined): string | undefined {
  const match = /^Bearer ([^\s]+)$/i.exec(header ?? '');
  const token = match?.[1];
  return secretTokenSchema.safeParse(token).success ? token : undefined;
}
