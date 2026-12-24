import { describe, expect, it } from 'vitest';

import { invalidSignIn, refusedSignIn, staffNextPath } from './sign-in-state';

const EMAIL = 'john.doe@example.com';

describe('refusedSignIn', () => {
  it('says the email or password is wrong, and refills the email', () => {
    expect(refusedSignIn({ status: 401, code: 'invalid_credentials' }, EMAIL, 1)).toMatchObject({
      formError: 'invalidCredentials',
      email: EMAIL,
    });
  });

  it('says how many minutes to wait when rate-limited', () => {
    expect(refusedSignIn({ status: 429, code: 'rate_limited' }, EMAIL, 15)).toMatchObject({
      formError: 'rateLimited',
      retryAfterMinutes: 15,
    });
  });

  it('says the service is unavailable when the API is down or busy', () => {
    for (const error of [
      { status: null, code: 'unavailable' },
      { status: 503, code: 'database_busy' },
    ]) {
      expect(refusedSignIn(error, EMAIL, 1).formError).toBe('unavailable');
    }
  });

  it('points at the field the API refused', () => {
    const error = {
      status: 400,
      code: 'validation_error',
      fieldErrors: [{ in: 'body' as const, path: 'email', code: 'invalid_format' }],
    };
    expect(refusedSignIn(error, EMAIL, 1)).toMatchObject({
      fieldErrors: { email: 'emailInvalid' },
    });
  });

  it('falls back to a generic message for anything else', () => {
    expect(refusedSignIn({ status: 500, code: 'unknown_error' }, EMAIL, 1).formError).toBe(
      'generic',
    );
  });

  it('gives each attempt a new `at`', () => {
    expect(
      refusedSignIn({ status: 401, code: 'invalid_credentials' }, EMAIL, 1).at,
    ).toBeGreaterThan(0);
  });
});

describe('invalidSignIn', () => {
  it('maps a missing password and a malformed email to their fields', () => {
    const state = invalidSignIn(
      [
        { path: 'email', code: 'invalid_format' },
        { path: 'password', code: 'too_small' },
      ],
      'john',
    );
    expect(state.fieldErrors).toEqual({ email: 'emailInvalid', password: 'passwordMissing' });
    expect(state.email).toBe('john');
  });

  it('says to check an overlong password, without its rules', () => {
    expect(invalidSignIn([{ path: 'password', code: 'too_big' }], EMAIL).fieldErrors).toEqual({
      password: 'passwordInvalid',
    });
  });

  it('is generic when no field of the form is named', () => {
    expect(invalidSignIn([{ path: 'root', code: 'unrecognized_keys' }], EMAIL)).toMatchObject({
      formError: 'generic',
    });
  });
});

describe('staffNextPath', () => {
  it('keeps a path on this site and refuses other hosts and the sign-in pages', () => {
    expect(staffNextPath('/orders?status=paid')).toBe('/orders?status=paid');
    expect(staffNextPath('//evil.test/orders')).toBeNull();
    expect(staffNextPath('/login')).toBeNull();
    expect(staffNextPath('/no-access')).toBeNull();
    expect(staffNextPath('/second-factor?next=%2Forders')).toBeNull();
    expect(staffNextPath('/second-factor/set-up?next=%2Forders')).toBeNull();
  });
});
