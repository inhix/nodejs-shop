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
  adminProductListQuerySchema,
  adminProductListSchema,
  adminProductSchema,
  adminVariantSchema,
  bulkProductPreviewRequestSchema,
  bulkProductPreviewSchema,
  bulkProductRequestSchema,
  bulkProductResponseSchema,
  createProductRequestSchema,
  idParamsSchema,
  updateProductRequestSchema,
  setStockRequestSchema,
  updateVariantRequestSchema,
  variantStockSchema,
  variantInputSchema,
  versionQuerySchema,
} from '@shop/contracts';
import type {
  AdminProduct,
  AdminProductList,
  AdminProductListQuery,
  AdminVariant,
  BulkProductPreview,
  BulkProductPreviewRequest,
  BulkProductRequest,
  BulkProductResponse,
  CreateProductRequest,
  IdParams,
  UpdateProductRequest,
  SetStockRequest,
  UpdateVariantRequest,
  VariantStock,
  User,
  VariantInput,
  VersionQuery,
} from '@shop/contracts';
import { z } from 'zod';

import { CurrentUser, RequestId, RequirePermission } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody, ValidParams, ValidQuery } from '../http/validation.js';
import { AdminProductsService } from './admin-products.service.js';
import { BulkProductsService } from './bulk-products.service.js';

/** Staff management of products (#73). */
@Controller('admin/products')
export class AdminProductsController {
  constructor(@Inject(AdminProductsService) private readonly service: AdminProductsService) {}

  @Get()
  @RequirePermission('catalog:read')
  @ResponseSchema(adminProductListSchema)
  list(
    @ValidQuery(adminProductListQuerySchema) query: AdminProductListQuery,
  ): Promise<AdminProductList> {
    return this.service.list(query);
  }

  @Get(':id')
  @RequirePermission('catalog:read')
  @ResponseSchema(adminProductSchema)
  get(@ValidParams(idParamsSchema) params: IdParams): Promise<AdminProduct> {
    return this.service.get(params.id);
  }

  @Post()
  @RequirePermission('catalog:write')
  @ResponseSchema(adminProductSchema)
  create(
    @ValidBody(createProductRequestSchema) body: CreateProductRequest,
    @CurrentUser() user: User,
    @RequestId() requestId: string,
  ): Promise<AdminProduct> {
    return this.service.create(body, { actorId: user.id, requestId });
  }

  @Patch(':id')
  @RequirePermission('catalog:write')
  @ResponseSchema(adminProductSchema)
  update(
    @ValidParams(idParamsSchema) params: IdParams,
    @ValidBody(updateProductRequestSchema) body: UpdateProductRequest,
    @CurrentUser() user: User,
    @RequestId() requestId: string,
  ): Promise<AdminProduct> {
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

  @Post(':id/variants')
  @RequirePermission('catalog:write')
  @ResponseSchema(adminVariantSchema)
  addVariant(
    @ValidParams(idParamsSchema) params: IdParams,
    @ValidBody(variantInputSchema) body: VariantInput,
    @CurrentUser() user: User,
    @RequestId() requestId: string,
  ): Promise<AdminVariant> {
    return this.service.addVariant(params.id, body, { actorId: user.id, requestId });
  }
}

/** Changes to many products at once (#725). */
@Controller('admin/products/bulk')
export class AdminBulkProductsController {
  constructor(@Inject(BulkProductsService) private readonly service: BulkProductsService) {}

  @Post('preview')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('catalog:write')
  @ResponseSchema(bulkProductPreviewSchema)
  preview(
    @ValidBody(bulkProductPreviewRequestSchema) body: BulkProductPreviewRequest,
  ): Promise<BulkProductPreview> {
    return this.service.preview(body);
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @RequirePermission('catalog:write')
  @ResponseSchema(bulkProductResponseSchema)
  save(
    @ValidBody(bulkProductRequestSchema) body: BulkProductRequest,
    @CurrentUser() user: User,
    @RequestId() requestId: string,
  ): Promise<BulkProductResponse> {
    return this.service.save(body, { actorId: user.id, requestId });
  }
}

/** Staff management of single variants (#73) and their stock (#77). */
@Controller('admin/variants')
export class AdminVariantsController {
  constructor(@Inject(AdminProductsService) private readonly service: AdminProductsService) {}

  @Get(':id/stock')
  @RequirePermission('inventory:read')
  @ResponseSchema(variantStockSchema)
  getStock(@ValidParams(idParamsSchema) params: IdParams): Promise<VariantStock> {
    return this.service.getStock(params.id);
  }

  @Put(':id/stock')
  @RequirePermission('inventory:write')
  @ResponseSchema(variantStockSchema)
  setStock(
    @ValidParams(idParamsSchema) params: IdParams,
    @ValidBody(setStockRequestSchema) body: SetStockRequest,
    @CurrentUser() user: User,
    @RequestId() requestId: string,
  ): Promise<VariantStock> {
    return this.service.setStock(params.id, body, { actorId: user.id, requestId });
  }

  @Patch(':id')
  @RequirePermission('catalog:write')
  @ResponseSchema(adminVariantSchema)
  update(
    @ValidParams(idParamsSchema) params: IdParams,
    @ValidBody(updateVariantRequestSchema) body: UpdateVariantRequest,
    @CurrentUser() user: User,
    @RequestId() requestId: string,
  ): Promise<AdminVariant> {
    return this.service.updateVariant(params.id, body, { actorId: user.id, requestId });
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
    await this.service.removeVariant(params.id, query.version, { actorId: user.id, requestId });
  }
}
