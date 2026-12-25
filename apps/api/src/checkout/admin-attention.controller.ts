import { Controller, Get, Inject } from '@nestjs/common';
import { attentionListSchema, paginationQuerySchema } from '@shop/contracts';
import type { AttentionList, PaginationQuery } from '@shop/contracts';

import { RequirePermission } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidQuery } from '../http/validation.js';
import { AdminAttentionService } from './admin-attention.service.js';

/** Everything that waits for a person, in one list (#477 V3). */
@Controller('admin/attention')
export class AdminAttentionController {
  constructor(@Inject(AdminAttentionService) private readonly service: AdminAttentionService) {}

  // All of it is on the order pages too, which need the same permission.
  @Get()
  @RequirePermission('orders:read')
  @ResponseSchema(attentionListSchema)
  list(@ValidQuery(paginationQuerySchema) query: PaginationQuery): Promise<AttentionList> {
    return this.service.list(query);
  }
}
