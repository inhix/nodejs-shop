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
import { ValidParams, ValidQuery } from '../http/validation.js';
import { ownerOf } from '../orders/orders.service.js';
import type { OrderCaller } from '../orders/orders.service.js';
import { secretTokenFrom } from '../platform/secret-token.js';
import { OrderActionsService } from './order-actions.service.js';

/**
 * Cancelling an order or switching it to cash on delivery (#174). Public because guests do it
 * too: the order's customer (session) or a guest with the order's token; anyone else gets 404.
 */
@Controller('store/orders/:id')
@Public()
export class StoreOrderActionsController {
  constructor(@Inject(OrderActionsService) private readonly service: OrderActionsService) {}

  @Post('cancel')
  @HttpCode(HttpStatus.OK)
  @ResponseSchema(orderSchema)
  cancel(
    @Req() request: FastifyRequest,
    @ValidParams(orderParamsSchema) params: OrderParams,
    @ValidQuery(orderLocaleQuerySchema) query: OrderLocaleQuery,
    @Headers(ORDER_TOKEN_HEADER) orderToken: string | undefined,
  ): Promise<Order> {
    return this.service.cancel(params.id, caller(request, orderToken), query.locale);
  }

  @Post('switch-to-cod')
  @HttpCode(HttpStatus.OK)
  @ResponseSchema(orderSchema)
  switchToCod(
    @Req() request: FastifyRequest,
    @ValidParams(orderParamsSchema) params: OrderParams,
    @ValidQuery(orderLocaleQuerySchema) query: OrderLocaleQuery,
    @Headers(ORDER_TOKEN_HEADER) orderToken: string | undefined,
  ): Promise<Order> {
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
