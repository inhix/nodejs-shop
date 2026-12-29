import { UNAVAILABLE_CODE } from '@shop/next-session/api-error';

/** The keys under `Auth.formErrors` in the messages. */
export type FormErrorKey =
  | 'invalidCredentials'
  | 'rateLimited'
  | 'rateLimitedHours'
  | 'unavailable'
  | 'connectionLost'
  | 'resetLinkInvalid'
  | 'alreadyVerified'
  | 'signedOut'
  | 'generic';

/** Which message a refused sign-in or registration shows above the form. */
export function formErrorKey(code: string): FormErrorKey {
  if (code === 'invalid_credentials') return 'invalidCredentials';
  if (code === 'rate_limited') return 'rateLimited';
  if (code === UNAVAILABLE_CODE || code === 'database_busy') return 'unavailable';
  if (code === 'connection_lost') return 'connectionLost';
  if (code === 'invalid_password_reset_token') return 'resetLinkInvalid';
  if (code === 'email_already_verified') return 'alreadyVerified';
  if (code === 'unauthenticated') return 'signedOut';
  return 'generic';
}

/** The keys under `Auth.fieldErrors` in the messages. */
export type FieldErrorKey =
  | 'emailTaken'
  | 'emailInvalid'
  | 'passwordShort'
  | 'passwordLong'
  | 'passwordBreached'
  | 'passwordIncorrect'
  | 'passwordUnchanged'
  | 'required'
  | 'nameMissing'
  | 'nameLong'
  | 'nameCharacters'
  | 'phoneInvalid'
  | 'codeIncorrect'
  | 'checkField';

/** The fields with messages of their own: field → error code → message key. */
const FIELD_MESSAGES: Readonly<Record<string, Readonly<Record<string, FieldErrorKey>>>> = {
  email: { email_taken: 'emailTaken', too_big: 'emailInvalid', invalid_format: 'emailInvalid' },
  password: {
    too_small: 'passwordShort',
    too_big: 'passwordLong',
    password_breached: 'passwordBreached',
  },
  // The reset form's field (#316): the same rules as at registration.
  newPassword: {
    too_small: 'passwordShort',
    too_big: 'passwordLong',
    password_breached: 'passwordBreached',
    // The password change only (#336).
    password_unchanged: 'passwordUnchanged',
  },
  // The password change (#336): the current password is checked by the API.
  currentPassword: {
    too_small: 'required',
    too_big: 'passwordIncorrect',
    incorrect_password: 'passwordIncorrect',
  },
  // A staff member's second factor (#593).
  code: { too_small: 'required', too_big: 'codeIncorrect', incorrect_code: 'codeIncorrect' },
  firstName: { too_small: 'nameMissing', too_big: 'nameLong', custom: 'nameCharacters' },
  lastName: { too_small: 'nameMissing', too_big: 'nameLong', custom: 'nameCharacters' },
  // "Особисті дані" (#400); an empty one is removed, so it is never too short.
  paternalName: { too_big: 'nameLong', custom: 'nameCharacters' },
  // The form on the contacts page (#695).
  name: { too_small: 'nameMissing', too_big: 'nameLong' },
  message: { too_small: 'required', too_big: 'nameLong' },
  phone: { invalid_phone: 'phoneInvalid', too_big: 'phoneInvalid' },
};

/**
 * The message key for a field's error code, the same whether the contract refused the input in
 * the action or the API did. Unknown codes get a generic "check this field".
 */
export function fieldErrorKey(field: string, code: string): FieldErrorKey {
  return FIELD_MESSAGES[field]?.[code] ?? 'checkField';
}

/** What a form shows above its fields: the message key and the numbers it needs. */
export interface FormErrorMessage {
  readonly key: FormErrorKey;
  readonly values: { minutes: number; hours: number };
}

/**
 * The message for a form's error, waits included: minutes, or hours for a long wait such as
 * the daily limit on verification emails (#321). `null` when the form has no error.
 */
export function formErrorMessage(state: {
  formError?: string;
  retryAfterMinutes?: number;
  retryAfterHours?: number;
}): FormErrorMessage | null {
  if (state.formError === undefined) return null;
  const values = { minutes: state.retryAfterMinutes ?? 1, hours: state.retryAfterHours ?? 1 };
  const key = formErrorKey(state.formError);
  return {
    key: key === 'rateLimited' && state.retryAfterHours !== undefined ? 'rateLimitedHours' : key,
    values,
  };
}
