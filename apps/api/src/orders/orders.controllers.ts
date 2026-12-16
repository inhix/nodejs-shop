import { Controller, Get, Headers, Inject } from '@nestjs/common';
import {
  ORDER_TOKEN_HEADER,
  orderListQuerySchema,
  orderListSchema,
  orderLocaleQuerySchema,
  orderParamsSchema,
  orderSchema,
} from '@shop/contracts';
import type {
  Order,
  OrderList,
  OrderListQuery,
  OrderLocaleQuery,
  OrderParams,
  User,
} from '@shop/contracts';

import { Authenticated, CurrentUser, Public } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidParams, ValidQuery } from '../http/validation.js';
import { secretTokenFrom } from '../platform/secret-token.js';
import { OrdersService, ownerOf } from './orders.service.js';

/** The signed-in customer's orders (#165). Another customer's order answers 404. */
@Controller('me/orders')
@Authenticated()
export class AccountOrdersController {
  constructor(@Inject(OrdersService) private readonly service: OrdersService) {}

  @Get()
  @ResponseSchema(orderListSchema)
  list(
    @CurrentUser() user: User,
    @ValidQuery(orderListQuerySchema) query: OrderListQuery,
  ): Promise<OrderList> {
    return this.service.listForUser(ownerOf(user), query);
  }

  @Get(':id')
  @ResponseSchema(orderSchema)
  get(
    @CurrentUser() user: User,
    @ValidParams(orderParamsSchema) params: OrderParams,
    @ValidQuery(orderLocaleQuerySchema) query: OrderLocaleQuery,
  ): Promise<Order> {
    return this.service.getForUser(ownerOf(user), params.id, query.locale);
  }
}

/**
 * A guest's order (#165), opened by the token returned when it was placed. The order ID alone
 * opens nothing: a missing or wrong token answers 404, as for an order that does not exist.
 */
@Controller('store/orders')
@Public()
export class GuestOrdersController {
  constructor(@Inject(OrdersService) private readonly service: OrdersService) {}

  @Get(':id')
  @ResponseSchema(orderSchema)
  get(
    @ValidParams(orderParamsSchema) params: OrderParams,
    @ValidQuery(orderLocaleQuerySchema) query: OrderLocaleQuery,
    @Headers(ORDER_TOKEN_HEADER) header: string | undefined,
  ): Promise<Order> {
    return this.service.getForGuest(params.id, secretTokenFrom(header), query.locale);
  }
}
