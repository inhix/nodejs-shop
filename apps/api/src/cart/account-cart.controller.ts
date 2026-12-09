import { Controller, Headers, HttpCode, HttpStatus, Inject, Post } from '@nestjs/common';
import { CART_TOKEN_HEADER, cartSchema, storeLocaleQuerySchema } from '@shop/contracts';
import type { Cart, StoreLocaleQuery, User } from '@shop/contracts';

import { Authenticated, CurrentUser } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidQuery } from '../http/validation.js';
import { cartTokenFrom } from './cart-token.js';
import { CartService } from './cart.service.js';

/**
 * The signed-in customer's cart actions (#161). Here, not in the users module: sign-in knows
 * nothing about carts, and the storefront calls this right after it.
 */
@Controller('me/cart')
@Authenticated()
export class AccountCartController {
  constructor(@Inject(CartService) private readonly service: CartService) {}

  /** Moves the guest cart from `X-Cart-Token` into the customer's cart. Safe to repeat. */
  @Post('merge')
  @HttpCode(HttpStatus.OK)
  @ResponseSchema(cartSchema)
  merge(
    @CurrentUser() user: User,
    @Headers(CART_TOKEN_HEADER) header: string | undefined,
    @ValidQuery(storeLocaleQuerySchema) query: StoreLocaleQuery,
  ): Promise<Cart> {
    // A malformed token is treated as none: nothing to merge.
    return this.service.merge(user.id, cartTokenFrom(header), query.locale);
  }
}
