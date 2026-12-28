import { Controller, Delete, Get, HttpCode, HttpStatus, Inject, Patch, Post } from '@nestjs/common';
import {
  addStaffNoteRequestSchema,
  adminOrderListQuerySchema,
  adminOrderListSchema,
  adminOrderSchema,
  cancelOrderRequestSchema,
  changeDeliveryRequestSchema,
  closeParcelRequestSchema,
  idParamsSchema,
  recordReceiptRequestSchema,
  recordRefundRequestSchema,
  returnOrderRequestSchema,
  staffNoteParamsSchema,
} from '@shop/contracts';
import type {
  AddStaffNoteRequest,
  AdminOrder,
  AdminOrderList,
  AdminOrderListQuery,
  CancelOrderRequest,
  ChangeDeliveryRequest,
  CloseParcelRequest,
  IdParams,
  RecordReceiptRequest,
  RecordRefundRequest,
  ReturnOrderRequest,
  StaffNoteParams,
  User,
} from '@shop/contracts';

import { CurrentUser, RequestId, RequirePermission } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody, ValidParams, ValidQuery } from '../http/validation.js';
import { StaffNotesService } from '../orders/staff-notes.service.js';
import { AdminOrdersService } from './admin-orders.service.js';
import { OrderDeliveryService } from './order-delivery.service.js';

/** Staff's orders (#247): look with `orders:read`, act with `orders:write`. */
@Controller('admin/orders')
export class AdminOrdersController {
  constructor(
    @Inject(AdminOrdersService) private readonly service: AdminOrdersService,
    @Inject(OrderDeliveryService) private readonly delivery: OrderDeliveryService,
    @Inject(StaffNotesService) private readonly notes: StaffNotesService,
  ) {}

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

  @Patch(':id/delivery')
  @RequirePermission('orders:write')
  @ResponseSchema(adminOrderSchema)
  async changeDelivery(
    @CurrentUser() actor: User,
    @ValidParams(idParamsSchema) params: IdParams,
    @ValidBody(changeDeliveryRequestSchema) body: ChangeDeliveryRequest,
    @RequestId() requestId: string,
  ): Promise<AdminOrder> {
    await this.delivery.change(params.id, body, actor, requestId);
    return this.service.get(params.id);
  }

  @Post(':id/notes')
  @RequirePermission('orders:write')
  @ResponseSchema(adminOrderSchema)
  async addNote(
    @CurrentUser() actor: User,
    @ValidParams(idParamsSchema) params: IdParams,
    @ValidBody(addStaffNoteRequestSchema) body: AddStaffNoteRequest,
    @RequestId() requestId: string,
  ): Promise<AdminOrder> {
    await this.notes.add(params.id, body.text, { actorId: actor.id, requestId });
    return this.service.get(params.id);
  }

  @Delete(':id/notes/:noteId')
  @RequirePermission('orders:write')
  @ResponseSchema(adminOrderSchema)
  async removeNote(
    @CurrentUser() actor: User,
    @ValidParams(staffNoteParamsSchema) params: StaffNoteParams,
    @RequestId() requestId: string,
  ): Promise<AdminOrder> {
    await this.notes.remove(params.id, params.noteId, { actorId: actor.id, requestId });
    return this.service.get(params.id);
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

  @Post(':id/return')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('orders:write')
  @ResponseSchema(adminOrderSchema)
  returnOrder(
    @CurrentUser() actor: User,
    @ValidParams(idParamsSchema) params: IdParams,
    @ValidBody(returnOrderRequestSchema) body: ReturnOrderRequest,
    @RequestId() requestId: string,
  ): Promise<AdminOrder> {
    return this.service.returnOrder(params.id, body.reason, actor, requestId);
  }

  @Post(':id/shipment/close')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('orders:write')
  @ResponseSchema(adminOrderSchema)
  closeParcel(
    @CurrentUser() actor: User,
    @ValidParams(idParamsSchema) params: IdParams,
    @ValidBody(closeParcelRequestSchema) body: CloseParcelRequest,
    @RequestId() requestId: string,
  ): Promise<AdminOrder> {
    return this.service.closeParcel(params.id, body.reason, actor, requestId);
  }

  @Post(':id/late-return')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('orders:write')
  @ResponseSchema(adminOrderSchema)
  returnLate(
    @CurrentUser() actor: User,
    @ValidParams(idParamsSchema) params: IdParams,
    @ValidBody(returnOrderRequestSchema) body: ReturnOrderRequest,
    @RequestId() requestId: string,
  ): Promise<AdminOrder> {
    return this.service.returnLate(params.id, body.reason, actor, requestId);
  }

  @Post(':id/refund/bank-transfer')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('orders:write')
  @ResponseSchema(adminOrderSchema)
  refundByTransfer(
    @CurrentUser() actor: User,
    @ValidParams(idParamsSchema) params: IdParams,
    @RequestId() requestId: string,
  ): Promise<AdminOrder> {
    return this.service.refundByTransfer(params.id, actor, requestId);
  }

  @Post(':id/refund/recorded')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('orders:write')
  @ResponseSchema(adminOrderSchema)
  recordRefund(
    @CurrentUser() actor: User,
    @ValidParams(idParamsSchema) params: IdParams,
    @ValidBody(recordRefundRequestSchema) body: RecordRefundRequest,
    @RequestId() requestId: string,
  ): Promise<AdminOrder> {
    return this.service.recordRefund(params.id, body, actor, requestId);
  }

  @Post(':id/receipt/recorded')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('orders:write')
  @ResponseSchema(adminOrderSchema)
  recordReceipt(
    @CurrentUser() actor: User,
    @ValidParams(idParamsSchema) params: IdParams,
    @ValidBody(recordReceiptRequestSchema) body: RecordReceiptRequest,
    @RequestId() requestId: string,
  ): Promise<AdminOrder> {
    return this.service.recordReceipt(params.id, body, actor, requestId);
  }
}
