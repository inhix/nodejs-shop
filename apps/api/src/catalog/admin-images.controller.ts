import { Controller, Delete, HttpCode, HttpStatus, Inject, Patch, Post, Put } from '@nestjs/common';
import {
  addImageRequestSchema,
  adminProductImageListSchema,
  adminProductImageSchema,
  idParamsSchema,
  imageUploadRequestSchema,
  imageUploadSchema,
  orderImagesRequestSchema,
  updateImageRequestSchema,
  versionQuerySchema,
} from '@shop/contracts';
import type {
  AddImageRequest,
  AdminProductImage,
  AdminProductImageList,
  IdParams,
  ImageUpload,
  ImageUploadRequest,
  OrderImagesRequest,
  UpdateImageRequest,
  User,
  VersionQuery,
} from '@shop/contracts';
import { z } from 'zod';

import { CurrentUser, RequestId, RequirePermission } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody, ValidParams, ValidQuery } from '../http/validation.js';
import { AdminImagesService } from './admin-images.service.js';

/** Staff management of product images (#84). A product's images come with the product. */
@Controller('admin')
export class AdminImagesController {
  constructor(@Inject(AdminImagesService) private readonly service: AdminImagesService) {}

  /** Nothing is created yet, so 200: the form is created by storage when it is used. */
  @Post('products/:id/images/uploads')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('catalog:write')
  @ResponseSchema(imageUploadSchema)
  createUpload(
    @ValidParams(idParamsSchema) params: IdParams,
    @ValidBody(imageUploadRequestSchema) body: ImageUploadRequest,
  ): Promise<ImageUpload> {
    return this.service.createUpload(params.id, body);
  }

  @Post('products/:id/images')
  @RequirePermission('catalog:write')
  @ResponseSchema(adminProductImageSchema)
  add(
    @ValidParams(idParamsSchema) params: IdParams,
    @ValidBody(addImageRequestSchema) body: AddImageRequest,
    @CurrentUser() user: User,
    @RequestId() requestId: string,
  ): Promise<AdminProductImage> {
    return this.service.add(params.id, body, { actorId: user.id, requestId });
  }

  @Put('products/:id/images/order')
  @RequirePermission('catalog:write')
  @ResponseSchema(adminProductImageListSchema)
  order(
    @ValidParams(idParamsSchema) params: IdParams,
    @ValidBody(orderImagesRequestSchema) body: OrderImagesRequest,
    @CurrentUser() user: User,
    @RequestId() requestId: string,
  ): Promise<AdminProductImageList> {
    return this.service.order(params.id, body, { actorId: user.id, requestId });
  }

  @Patch('product-images/:id')
  @RequirePermission('catalog:write')
  @ResponseSchema(adminProductImageSchema)
  update(
    @ValidParams(idParamsSchema) params: IdParams,
    @ValidBody(updateImageRequestSchema) body: UpdateImageRequest,
    @CurrentUser() user: User,
    @RequestId() requestId: string,
  ): Promise<AdminProductImage> {
    return this.service.update(params.id, body, { actorId: user.id, requestId });
  }

  @Delete('product-images/:id')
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
}
