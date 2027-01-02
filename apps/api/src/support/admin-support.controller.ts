import { Controller, Get, Inject, Put } from '@nestjs/common';
import {
  changeSupportRequestSchema,
  idParamsSchema,
  supportRequestCountSchema,
  supportRequestListQuerySchema,
  supportRequestListSchema,
  supportRequestSchema,
} from '@shop/contracts';
import type {
  ChangeSupportRequest,
  IdParams,
  SupportRequest,
  SupportRequestCount,
  SupportRequestList,
  SupportRequestListQuery,
  User,
} from '@shop/contracts';

import { CurrentUser, RequestId, RequirePermission } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody, ValidParams, ValidQuery } from '../http/validation.js';
import { SupportRequestsService } from './support-requests.service.js';

/** What customers sent, for staff with `support:write` (#820). */
@Controller('admin/support-requests')
export class AdminSupportController {
  constructor(@Inject(SupportRequestsService) private readonly requests: SupportRequestsService) {}

  @Get()
  @RequirePermission('support:write')
  @ResponseSchema(supportRequestListSchema)
  list(
    @ValidQuery(supportRequestListQuerySchema) query: SupportRequestListQuery,
  ): Promise<SupportRequestList> {
    return this.requests.list(query);
  }

  // Before `:id`, which would take it for one.
  @Get('count')
  @RequirePermission('support:write')
  @ResponseSchema(supportRequestCountSchema)
  count(): Promise<SupportRequestCount> {
    return this.requests.count();
  }

  @Get(':id')
  @RequirePermission('support:write')
  @ResponseSchema(supportRequestSchema)
  get(@ValidParams(idParamsSchema) params: IdParams): Promise<SupportRequest> {
    return this.requests.get(params.id);
  }

  @Put(':id/status')
  @RequirePermission('support:write')
  @ResponseSchema(supportRequestSchema)
  change(
    @ValidParams(idParamsSchema) params: IdParams,
    @ValidBody(changeSupportRequestSchema) body: ChangeSupportRequest,
    @CurrentUser() user: User,
    @RequestId() requestId: string,
  ): Promise<SupportRequest> {
    return this.requests.change(params.id, body, { actorId: user.id, requestId });
  }
}
