import { describe, expect, it } from 'vitest';

import {
  bearerToken,
  extendedExpiry,
  hashSessionToken,
  initialExpiry,
  newSessionToken,
} from './session-policy.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = new Date('2026-12-01T09:00:00Z');

function at(offsetMs: number): Date {
  return new Date(NOW.getTime() + offsetMs);
}

describe('initialExpiry', () => {
  it('gives customers 30 idle days and no absolute limit', () => {
    expect(initialExpiry('customer', NOW)).toEqual({
      expiresAt: at(30 * DAY),
      absoluteExpiresAt: null,
    });
  });

  it.each(['staff', 'admin'] as const)('gives %s 2 idle hours within 12 hours', (role) => {
    expect(initialExpiry(role, NOW)).toEqual({
      expiresAt: at(2 * HOUR),
      absoluteExpiresAt: at(12 * HOUR),
    });
  });
});

describe('initialExpiry of a session that replaces another', () => {
  it('does not outlive the limit of the one before (#575)', () => {
    const expiry = { expiresAt: at(HOUR), absoluteExpiresAt: at(HOUR) };
    expect(initialExpiry('staff', NOW, at(HOUR))).toEqual(expiry);
    expect(initialExpiry('staff', NOW, at(20 * HOUR)).absoluteExpiresAt).toEqual(at(12 * HOUR));
  });
});

describe('extendedExpiry', () => {
  it('does not write while more than half of the idle window is left', () => {
    const current = { expiresAt: at(16 * DAY), absoluteExpiresAt: null };
    expect(extendedExpiry('customer', current, NOW)).toBeUndefined();
  });

  it('restarts the idle window once less than half is left', () => {
    const current = { expiresAt: at(14 * DAY), absoluteExpiresAt: null };
    expect(extendedExpiry('customer', current, NOW)).toEqual(at(30 * DAY));
  });

  it('never extends a staff session past its absolute limit', () => {
    // Logged in 11 hours ago: 1 hour of the 12 is left, and 30 minutes of idle time.
    const current = { expiresAt: at(HOUR / 2), absoluteExpiresAt: at(HOUR) };
    expect(extendedExpiry('staff', current, NOW)).toEqual(at(HOUR));
  });

  it('does not write when the absolute limit leaves nothing to extend', () => {
    const current = { expiresAt: at(HOUR / 2), absoluteExpiresAt: at(HOUR / 2) };
    expect(extendedExpiry('staff', current, NOW)).toBeUndefined();
  });
});

describe('session tokens', () => {
  it('are 32 random bytes in base64url', () => {
    const token = newSessionToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newSessionToken()).not.toBe(token);
  });

  it('are stored as a SHA-256 hex digest, never as themselves', () => {
    const token = newSessionToken();
    expect(hashSessionToken(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashSessionToken(token)).not.toContain(token);
  });
});

describe('bearerToken', () => {
  const token = newSessionToken();

  it('reads the token from an Authorization header', () => {
    expect(bearerToken(`Bearer ${token}`)).toBe(token);
    expect(bearerToken(`bearer ${token}`)).toBe(token);
  });

  it.each([undefined, '', token, `Basic ${token}`, 'Bearer short', `Bearer ${token} extra`])(
    'ignores %j',
    (header) => {
      expect(bearerToken(header)).toBeUndefined();
    },
  );
});
