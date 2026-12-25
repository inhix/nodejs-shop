import {
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Inject,
  Patch,
  Post,
} from '@nestjs/common';
import {
  activeSessionListSchema,
  changePasswordRequestSchema,
  idParamsSchema,
  sessionSchema,
  updateProfileRequestSchema,
  userSchema,
} from '@shop/contracts';
import type {
  ActiveSessionList,
  ChangePasswordRequest,
  IdParams,
  Session,
  UpdateProfileRequest,
  User,
} from '@shop/contracts';
import { z } from 'zod';

import {
  Authenticated,
  CurrentAuth,
  CurrentSessionId,
  CurrentUser,
  RequestId,
} from '../http/access.js';
import type { RequestAuth } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody, ValidParams } from '../http/validation.js';
import { AuthService } from './auth.service.js';
import { ProfileService } from './profile.service.js';

/** The signed-in user's own details, password and devices. */
@Controller('me')
@Authenticated()
export class AccountController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(ProfileService) private readonly profile: ProfileService,
  ) {}

  /** Name, patronymic and phone (#400). The email and the role are not changed here. */
  @Patch()
  @ResponseSchema(userSchema)
  updateProfile(
    @CurrentUser() user: User,
    @ValidBody(updateProfileRequestSchema) body: UpdateProfileRequest,
    @RequestId() requestId: string,
  ): Promise<User> {
    return this.profile.update(user, body, requestId);
  }

  @Post('password')
  @HttpCode(HttpStatus.OK)
  @ResponseSchema(sessionSchema)
  changePassword(
    @CurrentAuth() auth: RequestAuth,
    @ValidBody(changePasswordRequestSchema) body: ChangePasswordRequest,
    @Headers('user-agent') userAgent: string | undefined,
  ): Promise<Session> {
    return this.auth.changePassword(auth, body, userAgent);
  }

  /** A new verification link (#267): one a minute, five a day. */
  @Post('email-verification')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ResponseSchema(z.undefined())
  async resendVerification(@CurrentUser() user: User): Promise<void> {
    await this.auth.resendVerification(user.id);
  }

  @Get('sessions')
  @ResponseSchema(activeSessionListSchema)
  listSessions(
    @CurrentUser() user: User,
    @CurrentSessionId() sessionId: string,
  ): Promise<ActiveSessionList> {
    return this.auth.listSessions(user.id, sessionId);
  }

  /** Every session of the account but the one asking (#484 Y3). */
  @Delete('sessions')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ResponseSchema(z.undefined())
  async revokeOtherSessions(
    @CurrentUser() user: User,
    @CurrentSessionId() sessionId: string,
  ): Promise<void> {
    await this.auth.revokeOtherSessions(user.id, sessionId);
  }

  @Delete('sessions/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ResponseSchema(z.undefined())
  async revokeSession(
    @CurrentUser() user: User,
    @ValidParams(idParamsSchema) params: IdParams,
  ): Promise<void> {
    await this.auth.revokeSession(user.id, params.id);
  }
}
