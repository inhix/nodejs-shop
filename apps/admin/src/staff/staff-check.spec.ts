import type { CurrentUser, Role } from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import { staffCheck } from './staff-check';

function user(role: Role): CurrentUser {
  return {
    id: '01937a5e-0000-7000-8000-000000000001',
    email: 'john.doe@example.com',
    firstName: 'John',
    lastName: 'Doe',
    role,
    locale: 'uk',
    emailVerified: true,
    paternalName: null,
    phone: null,
    session: {
      expiresAt: '2026-12-21T12:00:00.000Z',
      absoluteExpiresAt: '2026-12-21T20:00:00.000Z',
    },
    secondFactor: 'verified',
  };
}

describe('staffCheck', () => {
  it('lets staff and admins in', () => {
    for (const role of ['staff', 'admin'] as const) {
      const data = user(role);
      expect(staffCheck({ ok: true, data })).toEqual({ kind: 'staff', user: data });
    }
  });

  it('keeps customers out', () => {
    expect(staffCheck({ ok: true, data: user('customer') })).toEqual({ kind: 'not-staff' });
  });

  it('treats any 401 as a session that ended', () => {
    for (const code of ['unauthenticated', 'session_expired']) {
      expect(staffCheck({ ok: false, error: { status: 401, code } })).toEqual({
        kind: 'signed-out',
      });
    }
  });

  it('is unavailable when the API cannot say', () => {
    for (const error of [
      { status: null, code: 'unavailable' },
      { status: 503, code: 'database_busy' },
      { status: 429, code: 'rate_limited' },
      { status: 200, code: 'unknown_error' },
    ]) {
      expect(staffCheck({ ok: false, error })).toEqual({ kind: 'unavailable' });
    }
  });
});
