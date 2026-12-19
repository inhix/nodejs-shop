import { Controller, Delete, Get, HttpCode, HttpStatus, Inject, Post } from '@nestjs/common';
import {
  adminCodBlockListQuerySchema,
  adminCodBlockListSchema,
  adminCodBlockSchema,
  createCodBlockRequestSchema,
  idParamsSchema,
} from '@shop/contracts';
import type {
  AdminCodBlock,
  AdminCodBlockList,
  AdminCodBlockListQuery,
  CreateCodBlockRequest,
  IdParams,
  User,
} from '@shop/contracts';

import { CurrentUser, RequestId, RequirePermission } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody, ValidParams, ValidQuery } from '../http/validation.js';
import { CodBlocksService } from './cod-blocks.service.js';

/** Staff's "block cash on delivery" switch (#299): with `orders:write`, audit-logged. */
@Controller('admin/cod-blocks')
export class AdminCodBlocksController {
  constructor(@Inject(CodBlocksService) private readonly service: CodBlocksService) {}

  @Get()
  @RequirePermission('orders:write')
  @ResponseSchema(adminCodBlockListSchema)
  list(
    @ValidQuery(adminCodBlockListQuerySchema) query: AdminCodBlockListQuery,
  ): Promise<AdminCodBlockList> {
    return this.service.list(query);
  }

  @Post()
  @RequirePermission('orders:write')
  @ResponseSchema(adminCodBlockSchema)
  create(
    @ValidBody(createCodBlockRequestSchema) body: CreateCodBlockRequest,
    @CurrentUser() user: User,
    @RequestId() requestId: string,
  ): Promise<AdminCodBlock> {
    return this.service.create(body, { actorId: user.id, requestId });
  }

  /** Lifts the block; the record stays. */
  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('orders:write')
  @ResponseSchema(adminCodBlockSchema)
  lift(
    @ValidParams(idParamsSchema) params: IdParams,
    @CurrentUser() user: User,
    @RequestId() requestId: string,
  ): Promise<AdminCodBlock> {
    return this.service.lift(params.id, { actorId: user.id, requestId });
  }
}
