import { Controller, Get, Inject, Put } from '@nestjs/common';
import {
  adminContactDetailsSchema,
  saveContactDetailsRequestSchema,
  storeContactDetailsSchema,
} from '@shop/contracts';
import type {
  AdminContactDetails,
  SaveContactDetailsRequest,
  StoreContactDetails,
  User,
} from '@shop/contracts';

import { CurrentUser, Public, RequestId, RequirePermission } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody } from '../http/validation.js';
import { ContactDetailsService } from './contact-details.service.js';

/** How customers reach the shop, as administrators edit it (#734), with `settings:write`. */
@Controller('admin/contact-details')
export class AdminContactDetailsController {
  constructor(@Inject(ContactDetailsService) private readonly service: ContactDetailsService) {}

  @Get()
  @RequirePermission('settings:write')
  @ResponseSchema(adminContactDetailsSchema)
  get(): Promise<AdminContactDetails> {
    return this.service.forStaff();
  }

  @Put()
  @RequirePermission('settings:write')
  @ResponseSchema(adminContactDetailsSchema)
  save(
    @ValidBody(saveContactDetailsRequestSchema) body: SaveContactDetailsRequest,
    @CurrentUser() user: User,
    @RequestId() requestId: string,
  ): Promise<AdminContactDetails> {
    return this.service.save(body, { actorId: user.id, requestId });
  }
}

/** What the shop shows. */
@Controller('store/contact-details')
@Public()
export class StoreContactDetailsController {
  constructor(@Inject(ContactDetailsService) private readonly service: ContactDetailsService) {}

  @Get()
  @ResponseSchema(storeContactDetailsSchema)
  get(): Promise<StoreContactDetails> {
    return this.service.forCustomers();
  }
}
