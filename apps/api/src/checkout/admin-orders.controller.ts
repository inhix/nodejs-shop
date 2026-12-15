import { Controller, Get, HttpCode, HttpStatus, Inject, Post } from '@nestjs/common';
import {
  adminOrderListQuerySchema,
  adminOrderListSchema,
  adminOrderSchema,
  cancelOrderRequestSchema,
  idParamsSchema,
} from '@shop/contracts';
import type {
  AdminOrder,
  AdminOrderList,
  AdminOrderListQuery,
  CancelOrderRequest,
  IdParams,
  User,
} from '@shop/contracts';

import { CurrentUser, RequestId, RequirePermission } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody, ValidParams, ValidQuery } from '../http/validation.js';
import { AdminOrdersService } from './admin-orders.service.js';

/** Staff's orders (#247): look with `orders:read`, act with `orders:write`. */
@Controller('admin/orders')
export class AdminOrdersController {
  constructor(@Inject(AdminOrdersService) private readonly service: AdminOrdersService) {}

  @Get()
  @RequirePermission('orders:read')
  @ResponseSchema(adminOrderListSchema)
  list(@ValidQuery(adminOrderListQuerySchema) query: AdminOrderListQuery): Promise<AdminOrderList> {
    return this.service.list(query);
  }

  @Get(':id')
  @RequirePermission('orders:read')
  @ResponseSchema(adminOrderSchema)
  get(@ValidParams(idParamsSchema) params: IdParams): Promise<AdminOrder> {
    return this.service.get(params.id);
  }

  @Post(':id/fulfilment')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('orders:write')
  @ResponseSchema(adminOrderSchema)
  startFulfilment(
    @CurrentUser() actor: User,
    @ValidParams(idParamsSchema) params: IdParams,
    @RequestId() requestId: string,
  ): Promise<AdminOrder> {
    return this.service.startFulfilment(params.id, actor, requestId);
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('orders:write')
  @ResponseSchema(adminOrderSchema)
  cancel(
    @CurrentUser() actor: User,
    @ValidParams(idParamsSchema) params: IdParams,
    @ValidBody(cancelOrderRequestSchema) body: CancelOrderRequest,
    @RequestId() requestId: string,
  ): Promise<AdminOrder> {
    return this.service.cancel(params.id, body.reason, actor, requestId);
  }
}
