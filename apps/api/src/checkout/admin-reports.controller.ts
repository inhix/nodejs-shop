import { Controller, Get, Inject } from '@nestjs/common';
import { salesReportQuerySchema, salesReportSchema } from '@shop/contracts';
import type { SalesReport, SalesReportQuery } from '@shop/contracts';

import { RequirePermission } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidQuery } from '../http/validation.js';
import { AdminReportsService } from './admin-reports.service.js';

/** What the shop sold (#494), for administrators. */
@Controller('admin/reports')
export class AdminReportsController {
  constructor(@Inject(AdminReportsService) private readonly service: AdminReportsService) {}

  @Get('sales')
  @RequirePermission('reports:read')
  @ResponseSchema(salesReportSchema)
  sales(@ValidQuery(salesReportQuerySchema) query: SalesReportQuery): Promise<SalesReport> {
    return this.service.sales(query);
  }
}
