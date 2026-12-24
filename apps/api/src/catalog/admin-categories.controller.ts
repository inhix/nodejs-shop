import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import {
  adminCategoryListSchema,
  adminCategorySchema,
  createCategoryRequestSchema,
  versionQuerySchema,
  idParamsSchema,
  imageUploadRequestSchema,
  imageUploadSchema,
  orderCategoriesRequestSchema,
  setCategoryImageRequestSchema,
  updateCategoryRequestSchema,
} from '@shop/contracts';
import type {
  AdminCategory,
  AdminCategoryList,
  CreateCategoryRequest,
  VersionQuery,
  IdParams,
  ImageUpload,
  ImageUploadRequest,
  OrderCategoriesRequest,
  SetCategoryImageRequest,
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

  @Put('order')
  @RequirePermission('catalog:write')
  @ResponseSchema(adminCategoryListSchema)
  order(
    @ValidBody(orderCategoriesRequestSchema) body: OrderCategoriesRequest,
    @CurrentUser() user: User,
    @RequestId() requestId: string,
  ): Promise<AdminCategoryList> {
    return this.service.order(body, { actorId: user.id, requestId });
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
    @ValidQuery(versionQuerySchema) query: VersionQuery,
    @CurrentUser() user: User,
    @RequestId() requestId: string,
  ): Promise<void> {
    await this.service.remove(params.id, query.version, { actorId: user.id, requestId });
  }

  /** Nothing is created yet, so 200, as for product images. */
  @Post(':id/image/uploads')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('catalog:write')
  @ResponseSchema(imageUploadSchema)
  createImageUpload(
    @ValidParams(idParamsSchema) params: IdParams,
    @ValidBody(imageUploadRequestSchema) body: ImageUploadRequest,
  ): Promise<ImageUpload> {
    return this.service.createImageUpload(params.id, body);
  }

  @Put(':id/image')
  @RequirePermission('catalog:write')
  @ResponseSchema(adminCategorySchema)
  setImage(
    @ValidParams(idParamsSchema) params: IdParams,
    @ValidBody(setCategoryImageRequestSchema) body: SetCategoryImageRequest,
    @CurrentUser() user: User,
    @RequestId() requestId: string,
  ): Promise<AdminCategory> {
    return this.service.setImage(params.id, body, { actorId: user.id, requestId });
  }

  /** Answers the category, not 204: its next edit needs the new version. */
  @Delete(':id/image')
  @RequirePermission('catalog:write')
  @ResponseSchema(adminCategorySchema)
  removeImage(
    @ValidParams(idParamsSchema) params: IdParams,
    @ValidQuery(versionQuerySchema) query: VersionQuery,
    @CurrentUser() user: User,
    @RequestId() requestId: string,
  ): Promise<AdminCategory> {
    return this.service.removeImage(params.id, query.version, { actorId: user.id, requestId });
  }
}
