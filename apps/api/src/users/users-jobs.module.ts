import { Module } from '@nestjs/common';

import { AccountContactReader } from './account-contact.reader.js';
import { EmailVerificationService } from './email-verification.service.js';
import { PasswordResetService } from './password-reset.service.js';
import { SessionCleanupJob } from './session-cleanup.job.js';
import { PostgresSessionStore, SESSION_STORE } from './session.store.js';

/**
 * The users module's background jobs, for the worker process. Separate from `UsersModule` so
 * the worker does not load HTTP controllers, the global session guard or the rate limiter.
 */
@Module({
  providers: [
    { provide: SESSION_STORE, useClass: PostgresSessionStore },
    SessionCleanupJob,
    EmailVerificationService,
    PasswordResetService,
    AccountContactReader,
  ],
  exports: [
    SessionCleanupJob,
    EmailVerificationService,
    PasswordResetService,
    AccountContactReader,
  ],
})
export class UsersJobsModule {}
