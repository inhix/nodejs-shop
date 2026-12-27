import { Controller, HttpCode, HttpStatus, Inject, Post, Req } from '@nestjs/common';
import { supportMessageRequestSchema } from '@shop/contracts';
import type { SupportMessageRequest } from '@shop/contracts';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';

import { Public } from '../http/access.js';
import { clientKey } from '../http/rate-limit/client-key.js';
import { RATE_LIMITS } from '../http/rate-limit/policies.js';
import { RateLimiter } from '../http/rate-limit/rate-limiter.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody } from '../http/validation.js';
import { SupportMessagesService } from './support-messages.service.js';

/** The form on the contacts page (#695), for guests and customers alike. */
@Controller('store/support-messages')
@Public()
export class StoreSupportController {
  constructor(
    @Inject(SupportMessagesService) private readonly messages: SupportMessagesService,
    @Inject(RateLimiter) private readonly rateLimiter: RateLimiter,
  ) {}

  @Post()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ResponseSchema(z.undefined())
  async send(
    @Req() request: FastifyRequest,
    // Checked before the limit, so a typing mistake does not use up a message.
    @ValidBody(supportMessageRequestSchema) body: SupportMessageRequest,
  ): Promise<void> {
    await this.rateLimiter.consume(RATE_LIMITS.supportMessagesPerIp, clientKey(request.ip));
    await this.messages.receive(body);
  }
}
