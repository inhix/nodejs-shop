import { Controller, Get, Inject, Put } from '@nestjs/common';
import {
  adminInfoLineSchema,
  saveInfoLineRequestSchema,
  storeInfoLineSchema,
} from '@shop/contracts';
import type { AdminInfoLine, SaveInfoLineRequest, StoreInfoLine, User } from '@shop/contracts';

import { CurrentUser, Public, RequestId, RequirePermission } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody } from '../http/validation.js';
import { InfoLineService } from './info-line.service.js';

/** The line above the shop's header, as administrators edit it (#735), with `settings:write`. */
@Controller('admin/info-line')
export class AdminInfoLineController {
  constructor(@Inject(InfoLineService) private readonly service: InfoLineService) {}

  @Get()
  @RequirePermission('settings:write')
  @ResponseSchema(adminInfoLineSchema)
  get(): Promise<AdminInfoLine> {
    return this.service.forStaff();
  }

  @Put()
  @RequirePermission('settings:write')
  @ResponseSchema(adminInfoLineSchema)
  save(
    @ValidBody(saveInfoLineRequestSchema) body: SaveInfoLineRequest,
    @CurrentUser() user: User,
    @RequestId() requestId: string,
  ): Promise<AdminInfoLine> {
    return this.service.save(body, { actorId: user.id, requestId });
  }
}

/** What the shop shows. */
@Controller('store/info-line')
@Public()
export class StoreInfoLineController {
  constructor(@Inject(InfoLineService) private readonly service: InfoLineService) {}

  @Get()
  @ResponseSchema(storeInfoLineSchema)
  get(): Promise<StoreInfoLine> {
    return this.service.forCustomers();
  }
}
