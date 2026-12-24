import { Controller, Get, Inject } from '@nestjs/common';
import { adminOverviewSchema } from '@shop/contracts';
import type { AdminOverview, User } from '@shop/contracts';

import { CurrentUser, RequirePermission } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { AdminOverviewService } from './admin-overview.service.js';

/** The admin's first page (#493): what needs a person now. */
@Controller('admin/overview')
export class AdminOverviewController {
  constructor(@Inject(AdminOverviewService) private readonly service: AdminOverviewService) {}

  @Get()
  @RequirePermission('orders:read')
  @ResponseSchema(adminOverviewSchema)
  get(@CurrentUser() actor: User): Promise<AdminOverview> {
    return this.service.overview(actor);
  }
}
