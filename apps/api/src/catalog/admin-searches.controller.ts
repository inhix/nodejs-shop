import { Controller, Delete, Get, HttpCode, HttpStatus, Inject, Post } from '@nestjs/common';
import {
  adminHiddenSearchSchema,
  adminSearchesSchema,
  hideSearchRequestSchema,
  idParamsSchema,
} from '@shop/contracts';
import type {
  AdminHiddenSearch,
  AdminSearches,
  HideSearchRequest,
  IdParams,
  User,
} from '@shop/contracts';
import { z } from 'zod';

import { CurrentUser, RequestId, RequirePermission } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody, ValidParams } from '../http/validation.js';
import { PopularSearchesService } from './popular-searches.service.js';

/** Staff's view of popular searches, and hiding one from customers (#395, decision 9). */
@Controller('admin/searches')
export class AdminSearchesController {
  constructor(@Inject(PopularSearchesService) private readonly service: PopularSearchesService) {}

  @Get()
  @RequirePermission('catalog:read')
  @ResponseSchema(adminSearchesSchema)
  list(): Promise<AdminSearches> {
    return this.service.forStaff();
  }

  /** 200, not 201: hiding a hidden search answers the same. */
  @Post('hidden')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('catalog:write')
  @ResponseSchema(adminHiddenSearchSchema)
  hide(
    @ValidBody(hideSearchRequestSchema) body: HideSearchRequest,
    @CurrentUser() user: User,
    @RequestId() requestId: string,
  ): Promise<AdminHiddenSearch> {
    return this.service.hide(body, { actorId: user.id, requestId });
  }

  @Delete('hidden/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('catalog:write')
  @ResponseSchema(z.undefined())
  async show(
    @ValidParams(idParamsSchema) params: IdParams,
    @CurrentUser() user: User,
    @RequestId() requestId: string,
  ): Promise<void> {
    await this.service.show(params.id, { actorId: user.id, requestId });
  }
}
