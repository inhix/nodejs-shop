import { z } from 'zod';

import { defineEvent } from '../platform/outbox/outbox-event.js';

/**
 * A verification email is due (ADR 0023, #267): at registration, or the customer asked again.
 * The user ID only: the email job asks `EmailVerificationService` for a fresh token when it sends,
 * so no raw token is ever stored in the outbox or Redis.
 */
export const userVerificationRequested = defineEvent(
  'user.verification_requested',
  z.object({ userId: z.uuid() }).strict(),
);

/**
 * A password reset email is due: someone asked for one with this account's email. The user ID
 * only, as for verification: the token is made when the email is sent and stored as a hash.
 */
export const userPasswordResetRequested = defineEvent(
  'user.password_reset_requested',
  z.object({ userId: z.uuid() }).strict(),
);
