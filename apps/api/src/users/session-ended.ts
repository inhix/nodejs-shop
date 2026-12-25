import { HttpStatus } from '@nestjs/common';

import { ProblemException } from '../http/problem-details.filter.js';

/** The session ended while the request ran: signed out elsewhere, or reset by an admin. */
export function sessionEnded(): ProblemException {
  return new ProblemException(HttpStatus.UNAUTHORIZED, {
    code: 'session_expired',
    detail: 'Your session has ended. Sign in again.',
    headers: { 'www-authenticate': 'Bearer error="invalid_token"' },
  });
}
