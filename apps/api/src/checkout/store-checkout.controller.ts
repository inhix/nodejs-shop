import { Controller, Get, Headers, HttpCode, HttpStatus, Inject, Post, Req } from '@nestjs/common';
import {
  checkoutOptionsSchema,
  checkoutRequestSchema,
  IDEMPOTENCY_KEY_HEADER,
  idempotencyKeySchema,
  placedOrderSchema,
} from '@shop/contracts';
import type { CheckoutOptions, CheckoutRequest, PlacedOrderResponse } from '@shop/contracts';

import type { FastifyRequest } from 'fastify';

import { CurrentCartOwner } from '../cart/cart-owner.js';
import type { CartOwner } from '../cart/cart.service.js';
import { Public } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { clientKey } from '../http/rate-limit/client-key.js';
import { RATE_LIMITS } from '../http/rate-limit/policies.js';
import { RateLimiter } from '../http/rate-limit/rate-limiter.js';
import { ValidBody } from '../http/validation.js';
import { CheckoutService } from './checkout.service.js';

/**
 * Checkout (#167). Public: guests check out too. It works only on the caller's own cart (their
 * session, or their `X-Cart-Token`), so there is no cart ID to guess.
 */
@Controller('store/checkout')
@Public()
export class StoreCheckoutController {
  constructor(
    @Inject(CheckoutService) private readonly service: CheckoutService,
    @Inject(RateLimiter) private readonly rateLimiter: RateLimiter,
  ) {}

  /** What checkout can offer (#310), for the storefront's payment choice. */
  @Get('options')
  @ResponseSchema(checkoutOptionsSchema)
  options(): CheckoutOptions {
    return this.service.options();
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ResponseSchema(placedOrderSchema)
  async checkout(
    @Req() request: FastifyRequest,
    @CurrentCartOwner() owner: CartOwner,
    @Headers(IDEMPOTENCY_KEY_HEADER) idempotencyKey: string | undefined,
    @ValidBody(checkoutRequestSchema) body: CheckoutRequest,
  ): Promise<PlacedOrderResponse> {
    const key = idempotencyKeySchema.safeParse(idempotencyKey);
    if (!key.success) {
      // A plain problem, not `validation_error`: those point into the body, query or path.
      throw new ProblemException(HttpStatus.BAD_REQUEST, {
        code: 'idempotency_key_required',
        detail:
          'Send a new random Idempotency-Key per checkout attempt (8–128 letters, digits, - or _).',
      });
    }
    // Each checkout can hold stock for 30 minutes (#182 H4).
    await this.rateLimiter.consume(RATE_LIMITS.checkoutsPerIp, clientKey(request.ip));
    return this.service.checkout(owner, key.data, body, {
      ip: request.ip,
      user: request.auth?.user,
    });
  }
}
