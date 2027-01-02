import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';

import { DEFAULT_SHOP_NAME } from '../config/config.js';
import type { AppConfig } from '../config/config.js';
import { TokenSealer } from '../platform/sealed-token.js';
import { BackInStockModule } from '../catalog/back-in-stock.module.js';
import { CartModule } from '../cart/cart.module.js';
import { ReviewErasureModule } from '../feedback/feedback.module.js';
import { OrdersModule } from '../orders/orders.module.js';
import { AccountDeletionService } from './account-deletion.service.js';
import { AccountIdReader } from './account-id.reader.js';
import { AccountController } from './account.controller.js';
import { AdminUsersController } from './admin-users.controller.js';
import { AdminUsersService } from './admin-users.service.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { BREACHED_PASSWORD_CHECKER, HibpPasswordChecker } from './breached-passwords.js';
import { EmailVerificationService } from './email-verification.service.js';
import { PasswordResetService } from './password-reset.service.js';
import { ProfileService } from './profile.service.js';
import { SecondFactorChanges } from './second-factor-changes.js';
import { SecondFactorController } from './second-factor.controller.js';
import {
  SECOND_FACTOR_ISSUER,
  SECOND_FACTOR_SEALER,
  SecondFactorService,
} from './second-factor.service.js';
import { SessionGuard } from './session.guard.js';
import { PostgresSessionStore, SESSION_STORE } from './session.store.js';
import { StaffNamesReader } from './staff-names.reader.js';

/**
 * Accounts, sessions (ADR 0012) and staff administration of users. Registers the global,
 * deny-by-default guard (ADR 0013).
 */
@Module({
  // Deleting an account empties its cart, asks about its orders (#597), ends its waiting (#751)
  // and takes its name off reviews (#822).
  imports: [BackInStockModule, CartModule, OrdersModule, ReviewErasureModule],
  controllers: [AuthController, AccountController, SecondFactorController, AdminUsersController],
  providers: [
    AccountDeletionService,
    AccountIdReader,
    AuthService,
    AdminUsersService,
    EmailVerificationService,
    PasswordResetService,
    ProfileService,
    SecondFactorChanges,
    SecondFactorService,
    StaffNamesReader,
    { provide: SESSION_STORE, useClass: PostgresSessionStore },
    { provide: BREACHED_PASSWORD_CHECKER, useFactory: () => new HibpPasswordChecker() },
    { provide: APP_GUARD, useClass: SessionGuard },
  ],
  exports: [AccountIdReader, StaffNamesReader],
})
export class UsersModule {}

/** The users module's key and the shop's name, global so that `UsersModule` stays importable without a config. */
@Module({})
export class UsersKeysModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: UsersKeysModule,
      global: true,
      providers: [
        {
          provide: SECOND_FACTOR_SEALER,
          useValue: TokenSealer.fromBase64(
            config.SECOND_FACTOR_KEY,
            config.SECOND_FACTOR_KEY_PREVIOUS,
          ),
        },
        { provide: SECOND_FACTOR_ISSUER, useValue: config.SHOP_NAME_UK ?? DEFAULT_SHOP_NAME },
      ],
      exports: [SECOND_FACTOR_SEALER, SECOND_FACTOR_ISSUER],
    };
  }
}
