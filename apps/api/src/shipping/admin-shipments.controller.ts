import { Controller, Inject, Post } from '@nestjs/common';
import { adminShipmentSchema, createShipmentRequestSchema, idParamsSchema } from '@shop/contracts';
import type { AdminShipment, CreateShipmentRequest, IdParams, User } from '@shop/contracts';

import { CurrentUser, RequestId, RequirePermission } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody, ValidParams } from '../http/validation.js';
import { ShipmentsService } from './shipments.service.js';

/** Waybills from the admin panel (#249): `orders:write`, like the other order actions. */
@Controller('admin/orders/:id/shipment')
export class AdminShipmentsController {
  constructor(@Inject(ShipmentsService) private readonly shipments: ShipmentsService) {}

  /**
   * 201 with the shipment: `created` with its waybill number, or `queued` / `creating` while it
   * waits for Nova Poshta (the job finishes it). A repeat returns the same shipment.
   */
  @Post()
  @RequirePermission('orders:write')
  @ResponseSchema(adminShipmentSchema)
  async create(
    @CurrentUser() actor: User,
    @ValidParams(idParamsSchema) params: IdParams,
    @ValidBody(createShipmentRequestSchema) body: CreateShipmentRequest,
    @RequestId() requestId: string,
  ): Promise<AdminShipment> {
    return (await this.shipments.request(params.id, body, actor, requestId)).shipment;
  }
}
