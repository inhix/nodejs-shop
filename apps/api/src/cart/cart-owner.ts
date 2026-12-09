import { createParamDecorator } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { CART_TOKEN_HEADER } from '@shop/contracts';
import type { FastifyRequest } from 'fastify';

import { cartTokenFrom } from './cart-token.js';
import type { CartOwner } from './cart.service.js';

/**
 * Whose cart a `@Public()` cart route works on: the signed-in customer (the session guard has
 * resolved `request.auth`), or else the guest token in `X-Cart-Token`, if well-formed.
 */
export const CurrentCartOwner = createParamDecorator(
  (_data: unknown, context: ExecutionContext): CartOwner => {
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    if (request.auth !== undefined) return { userId: request.auth.user.id };
    const guestToken = cartTokenFrom(request.headers[CART_TOKEN_HEADER]);
    return guestToken === undefined ? {} : { guestToken };
  },
);
