import { Controller, Delete, Get, HttpCode, HttpStatus, Inject, Patch, Post } from '@nestjs/common';
import {
  createDetailsTemplateRequestSchema,
  detailsTemplateListSchema,
  detailsTemplateSchema,
  idParamsSchema,
  updateDetailsTemplateRequestSchema,
  versionQuerySchema,
} from '@shop/contracts';
import type {
  CreateDetailsTemplateRequest,
  DetailsTemplate,
  DetailsTemplateList,
  IdParams,
  UpdateDetailsTemplateRequest,
  User,
  VersionQuery,
} from '@shop/contracts';
import { z } from 'zod';

import { CurrentUser, RequestId, RequirePermission } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody, ValidParams, ValidQuery } from '../http/validation.js';
import { DetailsTemplatesService } from './details-templates.service.js';

/** Templates for product details, for everyone who edits products (#719). */
@Controller('admin/details-templates')
export class DetailsTemplatesController {
  constructor(@Inject(DetailsTemplatesService) private readonly service: DetailsTemplatesService) {}

  @Get()
  @RequirePermission('catalog:read')
  @ResponseSchema(detailsTemplateListSchema)
  list(): Promise<DetailsTemplateList> {
    return this.service.list();
  }

  @Post()
  @RequirePermission('catalog:write')
  @ResponseSchema(detailsTemplateSchema)
  create(
    @ValidBody(createDetailsTemplateRequestSchema) body: CreateDetailsTemplateRequest,
    @CurrentUser() user: User,
    @RequestId() requestId: string,
  ): Promise<DetailsTemplate> {
    return this.service.create(body, { actorId: user.id, requestId });
  }

  @Patch(':id')
  @RequirePermission('catalog:write')
  @ResponseSchema(detailsTemplateSchema)
  update(
    @ValidParams(idParamsSchema) params: IdParams,
    @ValidBody(updateDetailsTemplateRequestSchema) body: UpdateDetailsTemplateRequest,
    @CurrentUser() user: User,
    @RequestId() requestId: string,
  ): Promise<DetailsTemplate> {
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
}
