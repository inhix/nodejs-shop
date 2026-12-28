import { Controller, Get, Inject, Put } from '@nestjs/common';
import {
  adminLanguagesSchema,
  saveLanguagesRequestSchema,
  storeLanguagesSchema,
} from '@shop/contracts';
import type { AdminLanguages, SaveLanguagesRequest, StoreLanguages, User } from '@shop/contracts';

import { CurrentUser, Public, RequestId, RequirePermission } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody } from '../http/validation.js';
import { LanguagesService } from './languages.service.js';

/** The languages an administrator turned off (#729), with `settings:write`. */
@Controller('admin/languages')
export class AdminLanguagesController {
  constructor(@Inject(LanguagesService) private readonly service: LanguagesService) {}

  @Get()
  @RequirePermission('settings:write')
  @ResponseSchema(adminLanguagesSchema)
  get(): Promise<AdminLanguages> {
    return this.service.forStaff();
  }

  @Put()
  @RequirePermission('settings:write')
  @ResponseSchema(adminLanguagesSchema)
  save(
    @ValidBody(saveLanguagesRequestSchema) body: SaveLanguagesRequest,
    @CurrentUser() user: User,
    @RequestId() requestId: string,
  ): Promise<AdminLanguages> {
    return this.service.save(body, { actorId: user.id, requestId });
  }
}

/** The ones customers can choose. */
@Controller('store/languages')
@Public()
export class StoreLanguagesController {
  constructor(@Inject(LanguagesService) private readonly service: LanguagesService) {}

  @Get()
  @ResponseSchema(storeLanguagesSchema)
  get(): Promise<StoreLanguages> {
    return this.service.forCustomers();
  }
}
