import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';

import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { SessionGuard } from './session.guard.js';
import { PostgresSessionStore, SESSION_STORE } from './session.store.js';

/** Accounts and sessions (ADR 0012). Registers the global, deny-by-default guard (ADR 0013). */
@Module({
  controllers: [AuthController],
  providers: [
    AuthService,
    { provide: SESSION_STORE, useClass: PostgresSessionStore },
    { provide: APP_GUARD, useClass: SessionGuard },
  ],
})
export class UsersModule {}
