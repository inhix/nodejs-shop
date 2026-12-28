import { Controller, HttpCode, HttpStatus, Inject, Post, Req } from '@nestjs/common';
import { backInStockRequestSchema, stopBackInStockRequestSchema } from '@shop/contracts';
import type { BackInStockRequest, StopBackInStockRequest } from '@shop/contracts';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';

import { Public } from '../http/access.js';
import { clientKey } from '../http/rate-limit/client-key.js';
import { RATE_LIMITS } from '../http/rate-limit/policies.js';
import { emailKey, RateLimiter } from '../http/rate-limit/rate-limiter.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody } from '../http/validation.js';
import { BackInStockService } from './back-in-stock.service.js';

/** "Tell me when it's back" (#751), for guests and customers alike. */
@Controller('store/back-in-stock-requests')
@Public()
export class StoreBackInStockController {
  constructor(
    @Inject(BackInStockService) private readonly requests: BackInStockService,
    @Inject(RateLimiter) private readonly rateLimiter: RateLimiter,
  ) {}

  @Post()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ResponseSchema(z.undefined())
  async ask(
    @Req() request: FastifyRequest,
    @ValidBody(backInStockRequestSchema) body: BackInStockRequest,
  ): Promise<void> {
    await this.rateLimiter.consume(RATE_LIMITS.backInStockPerIp, clientKey(request.ip));
    await this.rateLimiter.consume(RATE_LIMITS.backInStockPerEmail, emailKey(body.email));
    await this.requests.ask(body);
  }

  /** The link in the email. No limit: a token cannot be guessed, and it only deletes. */
  @Post('stop')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ResponseSchema(z.undefined())
  async stop(
    @ValidBody(stopBackInStockRequestSchema) { token }: StopBackInStockRequest,
  ): Promise<void> {
    await this.requests.stop(token);
  }
}
