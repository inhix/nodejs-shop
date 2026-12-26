import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  confirmPasswordReset,
  requestPasswordReset,
  resendVerification,
  verifyEmail,
} from './recovery-actions';

type Answer = { status: number; body?: unknown; headers?: Record<string, string> } | 'throw';

interface MockState {
  sets: { name: string; value: string; options: Record<string, unknown> }[];
  calls: { path: string; init: Record<string, unknown> | undefined }[];
  answer: Answer;
}

const state = vi.hoisted((): MockState => ({ sets: [], calls: [], answer: { status: 204 } }));

vi.mock('next/headers', () => ({
  cookies: () =>
    Promise.resolve({
      get: () => undefined,
      set: (name: string, value: string, options: Record<string, unknown>) => {
        state.sets.push({ name, value, options });
      },
    }),
}));

class Redirected extends Error {
  constructor(readonly target: unknown) {
    super('NEXT_REDIRECT');
  }
}
vi.mock('../i18n/navigation', () => ({
  redirect: (target: unknown) => {
    throw new Redirected(target);
  },
}));

vi.mock('../api-client', () => ({
  getApiClient: () =>
    Promise.resolve({
      POST: (path: string, init?: Record<string, unknown>) => {
        state.calls.push({ path, init });
        const answer = state.answer;
        if (answer === 'throw') return Promise.reject(new TypeError('fetch failed'));
        const response = new Response(null, { status: answer.status, headers: answer.headers });
        return Promise.resolve(
          answer.status < 400 ? { data: answer.body, response } : { error: answer.body, response },
        );
      },
    }),
}));

const TOKEN = 'abcDEF0123456789_-xyzabcDEF0123456789_-xyz1';
const PASSWORD = 'a long and fresh passphrase';
const IDLE = { at: 0 };
/** The contract's error code for a value below its minimum. */
const BELOW_MINIMUM = 'too_small';
const problem = (status: number, code: string, extra: object = {}) => ({
  type: 'about:blank',
  title: 'Refused',
  status,
  code,
  instance: '/auth',
  ...extra,
});

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

const written = () => Object.fromEntries(state.sets.map((set) => [set.name, set.value]));

afterEach(() => {
  state.sets = [];
  state.calls = [];
  state.answer = { status: 204 };
});

describe('requestPasswordReset', () => {
  it('asks the API for a link and says it is on its way, whatever the account', async () => {
    const result = await requestPasswordReset(IDLE, form({ email: 'Olena@Example.com' }));

    expect(result).toMatchObject({ done: true, values: { email: 'Olena@Example.com' } });
    expect(state.calls).toEqual([
      { path: '/auth/password-reset/request', init: { body: { email: 'olena@example.com' } } },
    ]);
  });

  it('checks the email before calling the API', async () => {
    const result = await requestPasswordReset(IDLE, form({ email: 'not an email' }));

    expect(result.fieldErrors).toEqual({ email: 'invalid_format' });
    expect(state.calls).toEqual([]);
  });

  it('says how long to wait when rate-limited, and when the API is down', async () => {
    state.answer = {
      status: 429,
      body: problem(429, 'rate_limited'),
      headers: { 'retry-after': '600' },
    };
    expect(await requestPasswordReset(IDLE, form({ email: 'o@example.com' }))).toMatchObject({
      formError: 'rate_limited',
      retryAfterMinutes: 10,
    });

    state.answer = 'throw';
    expect(await requestPasswordReset(IDLE, form({ email: 'o@example.com' }))).toMatchObject({
      formError: 'unavailable',
    });
  });
});

describe('confirmPasswordReset', () => {
  it('sets the password, signs this browser out too, and goes to sign-in with the note', async () => {
    let target: unknown;
    try {
      await confirmPasswordReset(IDLE, form({ token: TOKEN, newPassword: PASSWORD, locale: 'en' }));
    } catch (thrown) {
      if (!(thrown instanceof Redirected)) throw thrown;
      target = thrown.target;
    }

    expect(target).toEqual({ href: { pathname: '/login', query: { reset: '1' } }, locale: 'en' });
    expect(state.calls).toEqual([
      {
        path: '/auth/password-reset/confirm',
        init: { body: { token: TOKEN, newPassword: PASSWORD } },
      },
    ]);
    expect(written()).toEqual({
      '__Host-session': '',
      '__Host-session-check': '',
      '__Host-signed-in': '',
      '__Host-cart-count': '',
      '__Host-orders': '',
    });
  });

  it('marks a breached password on its field and keeps the session cookies', async () => {
    state.answer = {
      status: 400,
      body: problem(400, 'validation_error', {
        errors: [{ in: 'body', pointer: '/newPassword', code: 'password_breached', detail: 'x' }],
      }),
    };

    const result = await confirmPasswordReset(IDLE, form({ token: TOKEN, newPassword: PASSWORD }));

    expect(Object.entries(result.fieldErrors ?? {})).toEqual([
      ['newPassword', 'password_breached'],
    ]);
    expect(state.sets).toEqual([]);
  });

  it('says the link is invalid when the API refuses the token', async () => {
    state.answer = { status: 400, body: problem(400, 'invalid_password_reset_token') };

    const result = await confirmPasswordReset(IDLE, form({ token: TOKEN, newPassword: PASSWORD }));

    expect(result).toMatchObject({ formError: 'invalid_password_reset_token' });
    expect(state.sets).toEqual([]);
  });

  it('treats a malformed token as an invalid link, without calling the API', async () => {
    const result = await confirmPasswordReset(
      IDLE,
      form({ token: 'short', newPassword: PASSWORD }),
    );

    expect(result).toMatchObject({ formError: 'invalid_password_reset_token' });
    expect(state.calls).toEqual([]);
  });

  it('checks the new password before calling the API', async () => {
    const tooShort = 'x'.repeat(7);
    const result = await confirmPasswordReset(IDLE, form({ token: TOKEN, newPassword: tooShort }));

    // Codes by constant: a string literal near a password field reads as a secret to scanners.
    expect(Object.entries(result.fieldErrors ?? {})).toEqual([['newPassword', BELOW_MINIMUM]]);
    expect(state.calls).toEqual([]);
  });
});

describe('verifyEmail', () => {
  it('confirms with the token', async () => {
    expect(await verifyEmail(TOKEN)).toEqual({ result: 'verified' });
    expect(state.calls).toEqual([{ path: '/auth/verify-email', init: { body: { token: TOKEN } } }]);
  });

  it('answers invalid for a used or expired token, and for a malformed one without a call', async () => {
    state.answer = { status: 400, body: problem(400, 'invalid_verification_token') };
    expect(await verifyEmail(TOKEN)).toEqual({ result: 'invalid' });

    state.calls = [];
    expect(await verifyEmail('short')).toEqual({ result: 'invalid' });
    expect(await verifyEmail(42)).toEqual({ result: 'invalid' });
    // A link without a token: the page sends what it found, `null`.
    expect(await verifyEmail(null)).toEqual({ result: 'invalid' });
    expect(state.calls).toEqual([]);
  });

  it('asks to sign in without a session, or in another account (#476 U1)', async () => {
    state.answer = { status: 401, body: problem(401, 'unauthenticated') };
    expect(await verifyEmail(TOKEN)).toEqual({ result: 'signIn' });

    state.answer = { status: 403, body: problem(403, 'verification_for_other_account') };
    expect(await verifyEmail(TOKEN)).toEqual({ result: 'otherAccount' });
  });

  it('answers an error, not invalid, when the API is busy or unreachable', async () => {
    state.answer = { status: 429, body: problem(429, 'rate_limited') };
    expect(await verifyEmail(TOKEN)).toEqual({ result: 'error', code: 'rate_limited' });

    state.answer = 'throw';
    expect(await verifyEmail(TOKEN)).toEqual({ result: 'error', code: 'unavailable' });
  });
});

describe('resendVerification', () => {
  it('says hours, not 1433 minutes, after the daily limit (#321)', async () => {
    state.answer = {
      status: 429,
      body: problem(429, 'rate_limited'),
      headers: { 'retry-after': '85965' },
    };

    const result = await resendVerification();

    expect(result).toMatchObject({ formError: 'rate_limited', retryAfterHours: 24 });
    expect(result.retryAfterMinutes).toBeUndefined();
  });

  it('keeps minutes up to an hour and a half', async () => {
    state.answer = {
      status: 429,
      body: problem(429, 'rate_limited'),
      headers: { 'retry-after': '5400' },
    };

    expect(await resendVerification()).toMatchObject({ retryAfterMinutes: 90 });
  });

  it('asks for a new link and says it was sent', async () => {
    expect(await resendVerification()).toMatchObject({ done: true });
    expect(state.calls).toEqual([{ path: '/me/email-verification', init: undefined }]);
  });

  it.each([
    [
      { status: 409, body: problem(409, 'email_already_verified') },
      { formError: 'email_already_verified' },
    ],
    [{ status: 401, body: problem(401, 'unauthenticated') }, { formError: 'unauthenticated' }],
    [
      { status: 429, body: problem(429, 'rate_limited'), headers: { 'retry-after': '45' } },
      { formError: 'rate_limited', retryAfterMinutes: 1 },
    ],
  ])('passes on a refusal: %j', async (answer, expected) => {
    state.answer = answer;

    expect(await resendVerification()).toMatchObject(expected);
  });
});
