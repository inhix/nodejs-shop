import { Controller, Headers, HttpCode, HttpStatus, Inject, Post } from '@nestjs/common';
import {
  checkoutRequestSchema,
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_KEY_PATTERN,
  placedOrderSchema,
} from '@shop/contracts';
import type { CheckoutRequest, PlacedOrderResponse } from '@shop/contracts';

import { CurrentCartOwner } from '../cart/cart-owner.js';
import type { CartOwner } from '../cart/cart.service.js';
import { Public } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { ValidBody } from '../http/validation.js';
import { CheckoutService } from './checkout.service.js';

/**
 * Checkout (#167). Public: guests check out too. It works only on the caller's own cart (their
 * session, or their `X-Cart-Token`), so there is no cart ID to guess.
 */
@Controller('store/checkout')
@Public()
export class StoreCheckoutController {
  constructor(@Inject(CheckoutService) private readonly service: CheckoutService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ResponseSchema(placedOrderSchema)
  checkout(
    @CurrentCartOwner() owner: CartOwner,
    @Headers(IDEMPOTENCY_KEY_HEADER) idempotencyKey: string | undefined,
    @ValidBody(checkoutRequestSchema) body: CheckoutRequest,
  ): Promise<PlacedOrderResponse> {
    if (idempotencyKey === undefined || !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
      // A plain problem, not `validation_error`: those point into the body, query or path.
      throw new ProblemException(HttpStatus.BAD_REQUEST, {
        code: 'idempotency_key_required',
        detail:
          'Send a new random Idempotency-Key per checkout attempt (8–128 letters, digits, - or _).',
      });
    }
    return this.service.checkout(owner, idempotencyKey, body);
  }
}
