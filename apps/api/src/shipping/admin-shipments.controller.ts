import {
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
} from '@nestjs/common';
import {
  adminShipmentSchema,
  bulkShipmentRequestSchema,
  bulkShipmentResponseSchema,
  cancelShipmentQuerySchema,
  createShipmentRequestSchema,
  idParamsSchema,
  printWaybillsQuerySchema,
} from '@shop/contracts';
import type {
  AdminShipment,
  BulkShipmentRequest,
  BulkShipmentResponse,
  CancelShipmentQuery,
  CreateShipmentRequest,
  IdParams,
  PrintWaybillsQuery,
  User,
} from '@shop/contracts';
import { z } from 'zod';

import { CurrentUser, RequestId, RequirePermission } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody, ValidParams, ValidQuery } from '../http/validation.js';
import { ShipmentsService } from './shipments.service.js';

/** Waybills from the admin panel (#249): `orders:write`, like the other order actions. */
@Controller('admin/orders/:id/shipment')
export class AdminShipmentsController {
  constructor(@Inject(ShipmentsService) private readonly shipments: ShipmentsService) {}

  /**
   * 201 with the shipment: `created` with its waybill number, or `queued` / `creating` while it
   * waits for Nova Poshta (the job finishes it), or `needs_check` when Nova Poshta may hold a
   * waybill it did not confirm (staff check, ADR 0020). A repeat returns the same shipment.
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

  /** Deletes the named live waybill (#251); a queued one is cancelled before it is created. */
  @Delete()
  @RequirePermission('orders:write')
  @ResponseSchema(adminShipmentSchema)
  cancel(
    @CurrentUser() actor: User,
    @ValidParams(idParamsSchema) params: IdParams,
    @ValidQuery(cancelShipmentQuerySchema) query: CancelShipmentQuery,
    @RequestId() requestId: string,
  ): Promise<AdminShipment> {
    return this.shipments.cancel(params.id, query.shipmentId, actor, requestId);
  }
}

/** The one answer that is a file, not JSON: checked to be bytes, sent as they are. */
const fileSchema = z.instanceof(Buffer);

/** Waybills for several orders at once (#251): queued, created by the worker. */
@Controller('admin/shipments')
export class AdminBulkShipmentsController {
  constructor(@Inject(ShipmentsService) private readonly shipments: ShipmentsService) {}

  @Post('bulk')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('orders:write')
  @ResponseSchema(bulkShipmentResponseSchema)
  bulk(
    @CurrentUser() actor: User,
    @ValidBody(bulkShipmentRequestSchema) body: BulkShipmentRequest,
    @RequestId() requestId: string,
  ): Promise<BulkShipmentResponse> {
    return this.shipments.bulk(body, actor, requestId);
  }

  /** Labels or waybills for parcels still with the shop, as one PDF made by Nova Poshta (#440). */
  @Get('print')
  @RequirePermission('orders:read')
  @Header('content-type', 'application/pdf')
  @ResponseSchema(fileSchema)
  print(@ValidQuery(printWaybillsQuerySchema) query: PrintWaybillsQuery): Promise<Buffer> {
    return this.shipments.print(query);
  }
}
