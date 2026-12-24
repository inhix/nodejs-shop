import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';

import { AccountController } from './account.controller.js';
import { AdminUsersController } from './admin-users.controller.js';
import { AdminUsersService } from './admin-users.service.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { BREACHED_PASSWORD_CHECKER, HibpPasswordChecker } from './breached-passwords.js';
import { EmailVerificationService } from './email-verification.service.js';
import { PasswordResetService } from './password-reset.service.js';
import { ProfileService } from './profile.service.js';
import { SessionGuard } from './session.guard.js';
import { PostgresSessionStore, SESSION_STORE } from './session.store.js';
import { StaffNamesReader } from './staff-names.reader.js';

/**
 * Accounts, sessions (ADR 0012) and staff administration of users. Registers the global,
 * deny-by-default guard (ADR 0013).
 */
@Module({
  controllers: [AuthController, AccountController, AdminUsersController],
  providers: [
    AuthService,
    AdminUsersService,
    EmailVerificationService,
    PasswordResetService,
    ProfileService,
    StaffNamesReader,
    { provide: SESSION_STORE, useClass: PostgresSessionStore },
    { provide: BREACHED_PASSWORD_CHECKER, useFactory: () => new HibpPasswordChecker() },
    { provide: APP_GUARD, useClass: SessionGuard },
  ],
  exports: [StaffNamesReader],
})
export class UsersModule {}
