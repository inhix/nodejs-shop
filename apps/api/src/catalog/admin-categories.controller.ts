import { Controller, Delete, Get, HttpCode, HttpStatus, Inject, Patch, Post } from '@nestjs/common';
import {
  adminCategoryListSchema,
  adminCategorySchema,
  createCategoryRequestSchema,
  deleteCategoryQuerySchema,
  idParamsSchema,
  updateCategoryRequestSchema,
} from '@shop/contracts';
import type {
  AdminCategory,
  AdminCategoryList,
  CreateCategoryRequest,
  DeleteCategoryQuery,
  IdParams,
  UpdateCategoryRequest,
  User,
} from '@shop/contracts';
import { z } from 'zod';

import { CurrentUser, RequestId, RequirePermission } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody, ValidParams, ValidQuery } from '../http/validation.js';
import { AdminCategoriesService } from './admin-categories.service.js';

/** Staff management of the category tree (#72). */
@Controller('admin/categories')
export class AdminCategoriesController {
  constructor(@Inject(AdminCategoriesService) private readonly service: AdminCategoriesService) {}

  @Get()
  @RequirePermission('catalog:read')
  @ResponseSchema(adminCategoryListSchema)
  list(): Promise<AdminCategoryList> {
    return this.service.list();
  }

  @Post()
  @RequirePermission('catalog:write')
  @ResponseSchema(adminCategorySchema)
  create(
    @ValidBody(createCategoryRequestSchema) body: CreateCategoryRequest,
    @CurrentUser() user: User,
    @RequestId() requestId: string,
  ): Promise<AdminCategory> {
    return this.service.create(body, { actorId: user.id, requestId });
  }

  @Patch(':id')
  @RequirePermission('catalog:write')
  @ResponseSchema(adminCategorySchema)
  update(
    @ValidParams(idParamsSchema) params: IdParams,
    @ValidBody(updateCategoryRequestSchema) body: UpdateCategoryRequest,
    @CurrentUser() user: User,
    @RequestId() requestId: string,
  ): Promise<AdminCategory> {
    return this.service.update(params.id, body, { actorId: user.id, requestId });
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('catalog:write')
  @ResponseSchema(z.undefined())
  async remove(
    @ValidParams(idParamsSchema) params: IdParams,
    @ValidQuery(deleteCategoryQuerySchema) query: DeleteCategoryQuery,
    @CurrentUser() user: User,
    @RequestId() requestId: string,
  ): Promise<void> {
    await this.service.remove(params.id, query.version, { actorId: user.id, requestId });
  }
}
