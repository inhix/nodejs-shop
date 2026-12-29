import { describe, expect, it } from 'vitest';

import { fieldErrorKey, formErrorKey, formErrorMessage } from './auth-messages';

describe('formErrorKey', () => {
  it.each([
    ['invalid_credentials', 'invalidCredentials'],
    ['rate_limited', 'rateLimited'],
    ['unavailable', 'unavailable'],
    ['database_busy', 'unavailable'],
    ['connection_lost', 'connectionLost'],
    ['invalid_password_reset_token', 'resetLinkInvalid'],
    ['email_already_verified', 'alreadyVerified'],
    ['unauthenticated', 'signedOut'],
    ['unknown_error', 'generic'],
  ])('%s → %s', (code, key) => {
    expect(formErrorKey(code)).toBe(key);
  });
});

describe('fieldErrorKey', () => {
  it.each([
    ['email', 'email_taken', 'emailTaken'],
    ['email', 'invalid_format', 'emailInvalid'],
    ['password', 'too_small', 'passwordShort'],
    ['password', 'too_big', 'passwordLong'],
    ['password', 'password_breached', 'passwordBreached'],
    ['code', 'incorrect_code', 'codeIncorrect'],
    ['newPassword', 'password_breached', 'passwordBreached'],
    ['newPassword', 'too_small', 'passwordShort'],
    ['firstName', 'too_small', 'nameMissing'],
    ['paternalName', 'too_big', 'nameLong'],
    ['phone', 'invalid_phone', 'phoneInvalid'],
    ['phone', 'too_big', 'phoneInvalid'],
    ['lastName', 'custom', 'nameCharacters'],
    ['password', 'invalid_type', 'checkField'],
    ['phone', 'too_small', 'checkField'],
  ])('%s %s → %s', (field, code, key) => {
    expect(fieldErrorKey(field, code)).toBe(key);
  });
});

describe('formErrorMessage', () => {
  it('says nothing without an error', () => {
    expect(formErrorMessage({})).toBeNull();
  });

  it('gives a wait in minutes, or in hours when the API asked for a long one (#321)', () => {
    expect(formErrorMessage({ formError: 'rate_limited', retryAfterMinutes: 3 })).toEqual({
      key: 'rateLimited',
      values: { minutes: 3, hours: 1 },
    });
    expect(formErrorMessage({ formError: 'rate_limited', retryAfterHours: 24 })).toEqual({
      key: 'rateLimitedHours',
      values: { minutes: 1, hours: 24 },
    });
  });

  it('maps other codes as before', () => {
    expect(formErrorMessage({ formError: 'invalid_credentials' })?.key).toBe('invalidCredentials');
  });
});

describe('the password change fields (#336)', () => {
  it('names a wrong or missing current password', () => {
    expect(fieldErrorKey('currentPassword', 'incorrect_password')).toBe('passwordIncorrect');
    expect(fieldErrorKey('currentPassword', 'too_small')).toBe('required');
    expect(fieldErrorKey('newPassword', 'password_breached')).toBe('passwordBreached');
    expect(fieldErrorKey('newPassword', 'password_unchanged')).toBe('passwordUnchanged');
  });
});
