import { Controller, Get, Inject, Put } from '@nestjs/common';
import {
  adminContactLinksSchema,
  saveContactLinksRequestSchema,
  storeContactLinksSchema,
} from '@shop/contracts';
import type {
  AdminContactLinks,
  SaveContactLinksRequest,
  StoreContactLinks,
  User,
} from '@shop/contracts';

import { CurrentUser, Public, RequestId, RequirePermission } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody } from '../http/validation.js';
import { ContactLinksService } from './contact-links.service.js';

/** The links as administrators edit them (#685), with `settings:write`. */
@Controller('admin/contact-links')
export class AdminContactLinksController {
  constructor(@Inject(ContactLinksService) private readonly service: ContactLinksService) {}

  @Get()
  @RequirePermission('settings:write')
  @ResponseSchema(adminContactLinksSchema)
  get(): Promise<AdminContactLinks> {
    return this.service.forStaff();
  }

  @Put()
  @RequirePermission('settings:write')
  @ResponseSchema(adminContactLinksSchema)
  save(
    @ValidBody(saveContactLinksRequestSchema) body: SaveContactLinksRequest,
    @CurrentUser() user: User,
    @RequestId() requestId: string,
  ): Promise<AdminContactLinks> {
    return this.service.save(body, { actorId: user.id, requestId });
  }
}

/** The ones customers see. */
@Controller('store/contact-links')
@Public()
export class StoreContactLinksController {
  constructor(@Inject(ContactLinksService) private readonly service: ContactLinksService) {}

  @Get()
  @ResponseSchema(storeContactLinksSchema)
  get(): Promise<StoreContactLinks> {
    return this.service.forCustomers();
  }
}
