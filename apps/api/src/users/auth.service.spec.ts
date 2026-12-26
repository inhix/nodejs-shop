import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Database } from '../database/drizzle.js';
import type { RateLimiter } from '../http/rate-limit/rate-limiter.js';
import { AuthService } from './auth.service.js';
import type { EmailVerificationService } from './email-verification.service.js';
import type { OutboxService } from '../platform/outbox/outbox.service.js';
import type { PasswordResetService } from './password-reset.service.js';
import type { BreachedPasswordChecker } from './breached-passwords.js';
import { verifyAgainstDummy, verifyPassword } from './password.js';
import type * as PasswordModule from './password.js';
import type { SessionStore } from './session.store.js';

vi.mock('./password.js', async (importOriginal) => ({
  ...(await importOriginal<typeof PasswordModule>()),
  verifyAgainstDummy: vi.fn(() => Promise.resolve()),
  verifyPassword: vi.fn(() => Promise.resolve(false)),
}));

/** A database whose user lookup finds `rows`; nothing else is used on a failed login. */
function databaseFinding(rows: readonly unknown[]): Database {
  const query = { from: () => query, where: () => query, limit: () => Promise.resolve(rows) };
  return { select: () => query } as unknown as Database;
}

function service(db: Database): AuthService {
  const limiter = {
    consume: () => Promise.resolve(),
    release: () => Promise.resolve(),
    reset: () => Promise.resolve(),
  } as unknown as RateLimiter;
  return new AuthService(
    db,
    {} as SessionStore,
    {} as BreachedPasswordChecker,
    limiter,
    {} as unknown as EmailVerificationService,
    {} as unknown as PasswordResetService,
    {} as unknown as OutboxService,
  );
}

const client = { ip: '10.0.0.1', userAgent: undefined };

describe('AuthService.login timing (ADR 0012)', () => {
  beforeEach(() => {
    vi.mocked(verifyAgainstDummy).mockClear();
    vi.mocked(verifyPassword).mockClear();
  });

  it('still runs a full password check for an unknown email, so timing reveals nothing', async () => {
    const auth = service(databaseFinding([]));
    await expect(
      auth.login({ email: 'nobody@example.com', password: 'some guess' }, client),
    ).rejects.toMatchObject({ code: 'invalid_credentials' });
    expect(verifyAgainstDummy).toHaveBeenCalledExactlyOnceWith('some guess');
    expect(verifyPassword).not.toHaveBeenCalled();
  });

  it('checks a known email against its own hash, not the dummy', async () => {
    const auth = service(
      databaseFinding([{ id: 'u1', passwordHash: '$argon2id$stored', role: 'customer' }]),
    );
    await expect(
      auth.login({ email: 'someone@example.com', password: 'wrong' }, client),
    ).rejects.toMatchObject({ code: 'invalid_credentials' });
    expect(verifyPassword).toHaveBeenCalledExactlyOnceWith('$argon2id$stored', 'wrong');
    expect(verifyAgainstDummy).not.toHaveBeenCalled();
  });
});

describe('AuthService.login rate-limit slots (ADR 0016)', () => {
  /** A limiter that records which windows got a slot back. */
  function recordingLimiter() {
    const released: string[] = [];
    const limiter = {
      consume: () => Promise.resolve(),
      release: (policy: { scope: string }) => {
        released.push(policy.scope);
        return Promise.resolve();
      },
      reset: () => Promise.resolve(),
    } as unknown as RateLimiter;
    return { limiter, released };
  }

  function serviceWith(db: Database, limiter: RateLimiter): AuthService {
    return new AuthService(
      db,
      {} as SessionStore,
      {} as BreachedPasswordChecker,
      limiter,
      {} as unknown as EmailVerificationService,
      {} as unknown as PasswordResetService,
      {} as unknown as OutboxService,
    );
  }

  it('gives both slots back when the attempt fails for another reason (#139)', async () => {
    const busy = new Error('canceling statement due to statement timeout');
    const query = { from: () => query, where: () => query, limit: () => Promise.reject(busy) };
    const { limiter, released } = recordingLimiter();
    const auth = serviceWith({ select: () => query } as unknown as Database, limiter);

    await expect(
      auth.login({ email: 'olena@example.com', password: 'right one' }, client),
    ).rejects.toBe(busy);
    expect(released.sort()).toEqual(['login-account', 'login-ip']);
  });

  it('keeps both slots for a wrong password', async () => {
    const { limiter, released } = recordingLimiter();
    const auth = serviceWith(databaseFinding([]), limiter);

    await expect(
      auth.login({ email: 'nobody@example.com', password: 'a guess' }, client),
    ).rejects.toMatchObject({ code: 'invalid_credentials' });
    expect(released).toEqual([]);
  });
});
