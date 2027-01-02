import { Controller, Get, Inject, Put } from '@nestjs/common';
import { adminOpeningHoursSchema, saveOpeningHoursRequestSchema } from '@shop/contracts';
import type { AdminOpeningHours, SaveOpeningHoursRequest, User } from '@shop/contracts';

import { CurrentUser, RequestId, RequirePermission } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody } from '../http/validation.js';
import { OpeningHoursService } from './opening-hours.service.js';

/** When staff answer customers, as administrators edit it (#820), with `settings:write`. */
@Controller('admin/opening-hours')
export class AdminOpeningHoursController {
  constructor(@Inject(OpeningHoursService) private readonly service: OpeningHoursService) {}

  @Get()
  @RequirePermission('settings:write')
  @ResponseSchema(adminOpeningHoursSchema)
  get(): Promise<AdminOpeningHours> {
    return this.service.forStaff();
  }

  @Put()
  @RequirePermission('settings:write')
  @ResponseSchema(adminOpeningHoursSchema)
  save(
    @ValidBody(saveOpeningHoursRequestSchema) body: SaveOpeningHoursRequest,
    @CurrentUser() user: User,
    @RequestId() requestId: string,
  ): Promise<AdminOpeningHours> {
    return this.service.save(body, { actorId: user.id, requestId });
  }
}
