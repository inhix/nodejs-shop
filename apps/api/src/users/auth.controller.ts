import { Controller, Get, HttpCode, HttpStatus, Inject, Post } from '@nestjs/common';
import {
  loginRequestSchema,
  passwordResetConfirmRequestSchema,
  passwordResetRequestSchema,
  registerRequestSchema,
  verifyEmailRequestSchema,
  sessionSchema,
  currentUserSchema,
} from '@shop/contracts';
import type {
  // The name `CurrentUser` is the parameter decorator's here.
  CurrentUser as CurrentUserResponse,
  LoginRequest,
  PasswordResetConfirmRequest,
  PasswordResetRequest,
  RegisterRequest,
  Session,
  User,
  VerifyEmailRequest,
} from '@shop/contracts';
import { z } from 'zod';

import {
  Authenticated,
  Client,
  CurrentSessionExpiry,
  CurrentSessionId,
  CurrentUser,
  Public,
  IgnoresStaleSession,
} from '../http/access.js';
import type { ClientInfo } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody } from '../http/validation.js';
import { AuthService } from './auth.service.js';
import type { SessionExpiry } from './session-policy.js';

@Controller()
export class AuthController {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  @Post('auth/register')
  @Public()
  @IgnoresStaleSession()
  @ResponseSchema(sessionSchema)
  register(
    @ValidBody(registerRequestSchema) body: RegisterRequest,
    @Client() client: ClientInfo,
  ): Promise<Session> {
    return this.auth.register(body, client);
  }

  @Post('auth/login')
  @HttpCode(HttpStatus.OK)
  @Public()
  @IgnoresStaleSession()
  @ResponseSchema(sessionSchema)
  login(
    @ValidBody(loginRequestSchema) body: LoginRequest,
    @Client() client: ClientInfo,
  ): Promise<Session> {
    return this.auth.login(body, client);
  }

  @Post('auth/verify-email')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Public()
  @IgnoresStaleSession()
  @ResponseSchema(z.undefined())
  async verifyEmail(@ValidBody(verifyEmailRequestSchema) body: VerifyEmailRequest): Promise<void> {
    await this.auth.verifyEmail(body.token);
  }

  /** The same 204 whether or not the email has an account (no enumeration). */
  @Post('auth/password-reset/request')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Public()
  @IgnoresStaleSession()
  @ResponseSchema(z.undefined())
  async requestPasswordReset(
    @ValidBody(passwordResetRequestSchema) body: PasswordResetRequest,
    @Client() client: ClientInfo,
  ): Promise<void> {
    await this.auth.requestPasswordReset(body.email, client);
  }

  @Post('auth/password-reset/confirm')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Public()
  @IgnoresStaleSession()
  @ResponseSchema(z.undefined())
  async confirmPasswordReset(
    @ValidBody(passwordResetConfirmRequestSchema) body: PasswordResetConfirmRequest,
  ): Promise<void> {
    await this.auth.confirmPasswordReset(body);
  }

  @Post('auth/logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Authenticated()
  @ResponseSchema(z.undefined())
  async logout(@CurrentSessionId() sessionId: string): Promise<void> {
    await this.auth.logout(sessionId);
  }

  /** The Next.js apps call it to keep their session cookie's Max-Age in step (ADR 0012). */
  @Get('me')
  @Authenticated()
  @ResponseSchema(currentUserSchema)
  me(
    @CurrentUser() user: User,
    @CurrentSessionExpiry() { expiresAt, absoluteExpiresAt }: SessionExpiry,
  ): CurrentUserResponse {
    return {
      ...user,
      session: {
        expiresAt: expiresAt.toISOString(),
        absoluteExpiresAt: absoluteExpiresAt?.toISOString() ?? null,
      },
    };
  }
}
