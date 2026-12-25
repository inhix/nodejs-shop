import { Controller, Get, HttpCode, HttpStatus, Inject, Post } from '@nestjs/common';
import {
  recoveryCodesSchema,
  secondFactorCodeRequestSchema,
  secondFactorConfirmedSchema,
  secondFactorSetupSchema,
  secondFactorStatusSchema,
  sessionSchema,
  startSecondFactorRequestSchema,
} from '@shop/contracts';
import type {
  RecoveryCodes,
  SecondFactorCodeRequest,
  SecondFactorConfirmed,
  SecondFactorSetup,
  SecondFactorStatus,
  Session,
  StartSecondFactorRequest,
} from '@shop/contracts';

import { Authenticated, Client, CurrentAuth, RequestId } from '../http/access.js';
import type { ClientInfo, RequestAuth } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody } from '../http/validation.js';
import { SecondFactorService } from './second-factor.service.js';

/**
 * The signed-in staff member's own second factor (ADR 0037). `@Authenticated()`, not a
 * permission: these are the routes a session without it needs.
 */
@Controller('me/second-factor')
@Authenticated()
export class SecondFactorController {
  constructor(@Inject(SecondFactorService) private readonly secondFactor: SecondFactorService) {}

  @Get()
  @ResponseSchema(secondFactorStatusSchema)
  status(@CurrentAuth() auth: RequestAuth): Promise<SecondFactorStatus> {
    return this.secondFactor.status(auth);
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @ResponseSchema(secondFactorSetupSchema)
  start(
    @CurrentAuth() auth: RequestAuth,
    @ValidBody(startSecondFactorRequestSchema) body: StartSecondFactorRequest,
  ): Promise<SecondFactorSetup> {
    return this.secondFactor.start(auth, body.currentPassword);
  }

  @Post('confirm')
  @HttpCode(HttpStatus.OK)
  @ResponseSchema(secondFactorConfirmedSchema)
  confirm(
    @CurrentAuth() auth: RequestAuth,
    @ValidBody(secondFactorCodeRequestSchema) body: SecondFactorCodeRequest,
    @Client() { userAgent }: ClientInfo,
    @RequestId() requestId: string,
  ): Promise<SecondFactorConfirmed> {
    return this.secondFactor.confirm(auth, body.code, { requestId, userAgent });
  }

  @Post('verify')
  @HttpCode(HttpStatus.OK)
  @ResponseSchema(sessionSchema)
  verify(
    @CurrentAuth() auth: RequestAuth,
    @ValidBody(secondFactorCodeRequestSchema) body: SecondFactorCodeRequest,
    @Client() { userAgent }: ClientInfo,
    @RequestId() requestId: string,
  ): Promise<Session> {
    return this.secondFactor.verify(auth, body.code, { requestId, userAgent });
  }

  @Post('recovery-codes')
  @HttpCode(HttpStatus.OK)
  @ResponseSchema(recoveryCodesSchema)
  recoveryCodes(
    @CurrentAuth() auth: RequestAuth,
    @ValidBody(secondFactorCodeRequestSchema) body: SecondFactorCodeRequest,
    @Client() { userAgent }: ClientInfo,
    @RequestId() requestId: string,
  ): Promise<RecoveryCodes> {
    return this.secondFactor.newRecoveryCodes(auth, body.code, { requestId, userAgent });
  }
}
