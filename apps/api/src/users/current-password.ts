import { PASSWORD_ERROR_CODES } from '@shop/contracts';

import { ValidationProblemException } from '../http/validation.js';

/**
 * A wrong current password is a field error (400), not a 401 or 403: the user is signed in and
 * allowed to do this; one value they typed is wrong (ADR 0012).
 */
export function incorrectCurrentPassword(): ValidationProblemException {
  return new ValidationProblemException([
    {
      in: 'body',
      pointer: '/currentPassword',
      code: PASSWORD_ERROR_CODES.incorrect,
      detail: 'The current password is incorrect.',
    },
  ]);
}
