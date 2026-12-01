import { Controller, Get, Headers, HttpCode, HttpStatus, Inject, Post } from '@nestjs/common';
import {
  loginRequestSchema,
  registerRequestSchema,
  sessionSchema,
  userSchema,
} from '@shop/contracts';
import type { LoginRequest, RegisterRequest, Session, User } from '@shop/contracts';
import { z } from 'zod';

import { Authenticated, CurrentSessionId, CurrentUser, Public } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody } from '../http/validation.js';
import { AuthService } from './auth.service.js';

@Controller()
export class AuthController {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  @Post('auth/register')
  @Public()
  @ResponseSchema(sessionSchema)
  register(
    @ValidBody(registerRequestSchema) body: RegisterRequest,
    @Headers('user-agent') userAgent: string | undefined,
  ): Promise<Session> {
    return this.auth.register(body, userAgent);
  }

  @Post('auth/login')
  @HttpCode(HttpStatus.OK)
  @Public()
  @ResponseSchema(sessionSchema)
  login(
    @ValidBody(loginRequestSchema) body: LoginRequest,
    @Headers('user-agent') userAgent: string | undefined,
  ): Promise<Session> {
    return this.auth.login(body, userAgent);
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
