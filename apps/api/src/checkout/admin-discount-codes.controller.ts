import { Controller, Delete, Get, HttpCode, HttpStatus, Inject, Patch, Post } from '@nestjs/common';
import {
  adminDiscountCodeListQuerySchema,
  adminDiscountCodeListSchema,
  adminDiscountCodeSchema,
  createDiscountCodeRequestSchema,
  idParamsSchema,
  updateDiscountCodeRequestSchema,
  versionQuerySchema,
} from '@shop/contracts';
import type {
  AdminDiscountCode,
  AdminDiscountCodeList,
  AdminDiscountCodeListQuery,
  CreateDiscountCodeRequest,
  IdParams,
  UpdateDiscountCodeRequest,
  User,
  VersionQuery,
} from '@shop/contracts';
import { z } from 'zod';

import { CurrentUser, RequestId, RequirePermission } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody, ValidParams, ValidQuery } from '../http/validation.js';
import { AdminDiscountCodesService } from './admin-discount-codes.service.js';

/** Staff's discount codes (#271), with `discounts:write`. */
@Controller('admin/discount-codes')
export class AdminDiscountCodesController {
  constructor(
    @Inject(AdminDiscountCodesService) private readonly service: AdminDiscountCodesService,
  ) {}

  @Get()
  @RequirePermission('discounts:write')
  @ResponseSchema(adminDiscountCodeListSchema)
  list(
    @ValidQuery(adminDiscountCodeListQuerySchema) query: AdminDiscountCodeListQuery,
  ): Promise<AdminDiscountCodeList> {
    return this.service.list(query);
  }

  @Get(':id')
  @RequirePermission('discounts:write')
  @ResponseSchema(adminDiscountCodeSchema)
  get(@ValidParams(idParamsSchema) params: IdParams): Promise<AdminDiscountCode> {
    return this.service.get(params.id);
  }

  @Post()
  @RequirePermission('discounts:write')
  @ResponseSchema(adminDiscountCodeSchema)
  create(
    @ValidBody(createDiscountCodeRequestSchema) body: CreateDiscountCodeRequest,
    @CurrentUser() user: User,
    @RequestId() requestId: string,
  ): Promise<AdminDiscountCode> {
    return this.service.create(body, { actorId: user.id, requestId });
  }

  @Patch(':id')
  @RequirePermission('discounts:write')
  @ResponseSchema(adminDiscountCodeSchema)
  update(
    @ValidParams(idParamsSchema) params: IdParams,
    @ValidBody(updateDiscountCodeRequestSchema) body: UpdateDiscountCodeRequest,
    @CurrentUser() user: User,
    @RequestId() requestId: string,
  ): Promise<AdminDiscountCode> {
    return this.service.update(params.id, body, { actorId: user.id, requestId });
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('discounts:write')
  @ResponseSchema(z.undefined())
  async remove(
    @ValidParams(idParamsSchema) params: IdParams,
    @ValidQuery(versionQuerySchema) query: VersionQuery,
    @CurrentUser() user: User,
    @RequestId() requestId: string,
  ): Promise<void> {
    await this.service.remove(params.id, query.version, { actorId: user.id, requestId });
  }
}
