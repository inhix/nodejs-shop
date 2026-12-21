import { describe, expect, it } from 'vitest';

import { nextCheckAt } from './session-cookie.js';

const NOW = new Date('2026-12-18T10:00:00.000Z');

describe('nextCheckAt', () => {
  it('is half-way to the expiry, where the API first extends a freshly set one', () => {
    expect(nextCheckAt({ expiresAt: '2026-12-18T12:00:00.000Z' }, NOW)).toBe(
      Date.parse('2026-12-18T11:00:00.000Z'),
    );
  });

  it('is half-way too while the absolute limit is still ahead of the expiry', () => {
    const session = {
      expiresAt: '2026-12-18T12:00:00.000Z',
      absoluteExpiresAt: '2026-12-18T20:00:00.000Z',
    };
    expect(nextCheckAt(session, NOW)).toBe(Date.parse('2026-12-18T11:00:00.000Z'));
  });

  it('is the end of a session capped at its absolute limit, which never moves again', () => {
    const end = '2026-12-18T11:00:00.000Z';
    expect(nextCheckAt({ expiresAt: end, absoluteExpiresAt: end }, NOW)).toBe(Date.parse(end));
  });
});
