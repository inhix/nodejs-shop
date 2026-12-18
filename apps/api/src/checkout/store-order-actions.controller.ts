import { Controller, Headers, HttpCode, HttpStatus, Inject, Post, Req } from '@nestjs/common';
import {
  ORDER_TOKEN_HEADER,
  orderLocaleQuerySchema,
  orderParamsSchema,
  orderSchema,
} from '@shop/contracts';
import type { Order, OrderLocaleQuery, OrderParams } from '@shop/contracts';
import type { FastifyRequest } from 'fastify';

import { Public } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { clientKey } from '../http/rate-limit/client-key.js';
import { RATE_LIMITS } from '../http/rate-limit/policies.js';
import { RateLimiter } from '../http/rate-limit/rate-limiter.js';
import { ValidParams, ValidQuery } from '../http/validation.js';
import { ownerOf } from '../orders/orders.service.js';
import type { OrderCaller } from '../orders/orders.service.js';
import { secretTokenFrom } from '../platform/secret-token.js';
import { OrderActionsService } from './order-actions.service.js';

/**
 * Cancelling an order or switching it to cash on delivery (#174). Public because guests do it
 * too: the order's customer (session) or a guest with the order's token; anyone else gets 404.
 * Both share one per-IP limit, counted before anything else, unknown orders included.
 */
@Controller('store/orders/:id')
@Public()
export class StoreOrderActionsController {
  constructor(
    @Inject(OrderActionsService) private readonly service: OrderActionsService,
    @Inject(RateLimiter) private readonly rateLimiter: RateLimiter,
  ) {}

  @Post('cancel')
  @HttpCode(HttpStatus.OK)
  @ResponseSchema(orderSchema)
  async cancel(
    @Req() request: FastifyRequest,
    @ValidParams(orderParamsSchema) params: OrderParams,
    @ValidQuery(orderLocaleQuerySchema) query: OrderLocaleQuery,
    @Headers(ORDER_TOKEN_HEADER) orderToken: string | undefined,
  ): Promise<Order> {
    await this.rateLimiter.consume(RATE_LIMITS.orderActionsPerIp, clientKey(request.ip));
    return this.service.cancel(params.id, caller(request, orderToken), query.locale);
  }

  @Post('switch-to-cod')
  @HttpCode(HttpStatus.OK)
  @ResponseSchema(orderSchema)
  async switchToCod(
    @Req() request: FastifyRequest,
    @ValidParams(orderParamsSchema) params: OrderParams,
    @ValidQuery(orderLocaleQuerySchema) query: OrderLocaleQuery,
    @Headers(ORDER_TOKEN_HEADER) orderToken: string | undefined,
  ): Promise<Order> {
    await this.rateLimiter.consume(RATE_LIMITS.orderActionsPerIp, clientKey(request.ip));
    return this.service.switchToCod(params.id, caller(request, orderToken), query.locale);
  }
}

function caller(request: FastifyRequest, orderToken: string | undefined): OrderCaller {
  const token = secretTokenFrom(orderToken);
  return {
    ...(request.auth === undefined ? {} : ownerOf(request.auth.user)),
    ...(token === undefined ? {} : { orderToken: token }),
  };
}
