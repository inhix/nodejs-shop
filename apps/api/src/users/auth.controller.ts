import { Controller, Get, HttpCode, HttpStatus, Inject, Post } from '@nestjs/common';
import {
  loginRequestSchema,
  registerRequestSchema,
  verifyEmailRequestSchema,
  sessionSchema,
  userSchema,
} from '@shop/contracts';
import type {
  LoginRequest,
  RegisterRequest,
  Session,
  User,
  VerifyEmailRequest,
} from '@shop/contracts';
import { z } from 'zod';

import {
  Authenticated,
  Client,
  CurrentSessionId,
  CurrentUser,
  Public,
  IgnoresStaleSession,
} from '../http/access.js';
import type { ClientInfo } from '../http/access.js';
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

  @Post('auth/logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Authenticated()
  @ResponseSchema(z.undefined())
  async logout(@CurrentSessionId() sessionId: string): Promise<void> {
    await this.auth.logout(sessionId);
  }

  @Get('me')
  @Authenticated()
  @ResponseSchema(userSchema)
  me(@CurrentUser() user: User): User {
    return user;
  }
}
