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
  CurrentUser,
  LoginRequest,
  PasswordResetConfirmRequest,
  PasswordResetRequest,
  RegisterRequest,
  Session,
  VerifyEmailRequest,
} from '@shop/contracts';
import { z } from 'zod';

import {
  Authenticated,
  Client,
  CurrentAuth,
  PreviousAuth,
  Public,
  IgnoresStaleSession,
} from '../http/access.js';
import type { ClientInfo, RequestAuth } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody } from '../http/validation.js';
import { AuthService } from './auth.service.js';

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
    @PreviousAuth() previous: RequestAuth | undefined,
  ): Promise<Session> {
    return this.auth.register(body, client, previous?.sessionId);
  }

  @Post('auth/login')
  @HttpCode(HttpStatus.OK)
  @Public()
  @IgnoresStaleSession()
  @ResponseSchema(sessionSchema)
  login(
    @ValidBody(loginRequestSchema) body: LoginRequest,
    @Client() client: ClientInfo,
    @PreviousAuth() previous: RequestAuth | undefined,
  ): Promise<Session> {
    return this.auth.login(body, client, previous?.sessionId);
  }

  /** Only the signed-in account's own link (#476 U1). */
  @Post('auth/verify-email')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Authenticated()
  @ResponseSchema(z.undefined())
  async verifyEmail(
    @CurrentAuth() { user }: RequestAuth,
    @ValidBody(verifyEmailRequestSchema) body: VerifyEmailRequest,
  ): Promise<void> {
    await this.auth.verifyEmail(user.id, body.token);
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
    @Client() client: ClientInfo,
  ): Promise<void> {
    await this.auth.confirmPasswordReset(body, client);
  }

  @Post('auth/logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Authenticated()
  @ResponseSchema(z.undefined())
  async logout(@CurrentAuth() auth: RequestAuth, @Client() client: ClientInfo): Promise<void> {
    await this.auth.logout(auth, client);
  }

  /** The Next.js apps call it to keep their session cookie's Max-Age in step (ADR 0012). */
  @Get('me')
  @Authenticated()
  @ResponseSchema(currentUserSchema)
  me(@CurrentAuth() { user, expiry, secondFactor }: RequestAuth): CurrentUser {
    const { expiresAt, absoluteExpiresAt } = expiry;
    return {
      ...user,
      session: {
        expiresAt: expiresAt.toISOString(),
        absoluteExpiresAt: absoluteExpiresAt?.toISOString() ?? null,
      },
      secondFactor,
    };
  }
}
