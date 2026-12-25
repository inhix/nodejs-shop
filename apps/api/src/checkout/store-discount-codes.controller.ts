import { Controller, HttpCode, HttpStatus, Inject, Post, Req } from '@nestjs/common';
import { discountCheckRequestSchema, discountCheckSchema } from '@shop/contracts';
import type { DiscountCheck, DiscountCheckRequest } from '@shop/contracts';
import type { FastifyRequest } from 'fastify';

import { CurrentCartOwner } from '../cart/cart-owner.js';
import { CartService } from '../cart/cart.service.js';
import type { CartOwner } from '../cart/cart.service.js';
import { Public } from '../http/access.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { clientKey } from '../http/rate-limit/client-key.js';
import { RATE_LIMITS } from '../http/rate-limit/policies.js';
import { RateLimiter } from '../http/rate-limit/rate-limiter.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody } from '../http/validation.js';
import { DiscountsService } from './discounts.service.js';

/**
 * A discount code's effect on the caller's cart before checkout (#293, ADR 0026). Public, on the
 * caller's own cart only; limited per IP so codes cannot be guessed by trying many (decision 5).
 */
@Controller('store/discount-codes')
@Public()
export class StoreDiscountCodesController {
  constructor(
    @Inject(DiscountsService) private readonly discounts: DiscountsService,
    @Inject(CartService) private readonly carts: CartService,
    @Inject(RateLimiter) private readonly rateLimiter: RateLimiter,
  ) {}

  @Post('check')
  @HttpCode(HttpStatus.OK)
  @ResponseSchema(discountCheckSchema)
  async check(
    @Req() request: FastifyRequest,
    @CurrentCartOwner() owner: CartOwner,
    @ValidBody(discountCheckRequestSchema) body: DiscountCheckRequest,
  ): Promise<DiscountCheck> {
    await this.rateLimiter.consume(RATE_LIMITS.discountChecksPerIp, clientKey(request.ip));
    const cart = await this.carts.get(owner, 'uk');
    if (cart.subtotal.amount === 0) {
      throw new ProblemException(HttpStatus.BAD_REQUEST, {
        code: 'cart_empty',
        detail: 'The cart is empty.',
      });
    }
    const applied = await this.discounts.evaluate(body.code, cart.subtotal.amount);
    // Only the signed-in account: a phone or email typed here could be anyone's (#423 M2).
    if (owner.userId !== undefined) {
      await this.discounts.refuseUsed(applied, { userId: owner.userId });
    }
    const money = (amount: number) => ({ amount, currency: cart.subtotal.currency });
    return {
      code: applied.code,
      subtotal: cart.subtotal,
      discount: money(applied.amount),
      total: money(cart.subtotal.amount - applied.amount),
    };
  }
}
