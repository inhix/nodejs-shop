import { describe, expect, it } from 'vitest';

import { fieldErrorKey, formErrorKey } from './auth-messages';

describe('formErrorKey', () => {
  it.each([
    ['invalid_credentials', 'invalidCredentials'],
    ['rate_limited', 'rateLimited'],
    ['unavailable', 'unavailable'],
    ['database_busy', 'unavailable'],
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
    ['newPassword', 'password_breached', 'passwordBreached'],
    ['newPassword', 'too_small', 'passwordShort'],
    ['firstName', 'too_small', 'nameMissing'],
    ['lastName', 'custom', 'nameCharacters'],
    ['password', 'invalid_type', 'checkField'],
    ['phone', 'too_small', 'checkField'],
  ])('%s %s → %s', (field, code, key) => {
    expect(fieldErrorKey(field, code)).toBe(key);
  });
});
