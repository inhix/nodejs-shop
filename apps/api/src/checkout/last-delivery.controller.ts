import { Controller, Get, Inject } from '@nestjs/common';
import { lastDeliverySchema } from '@shop/contracts';
import type { LastDelivery, User } from '@shop/contracts';

import { Authenticated, CurrentUser } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { OrdersService, ownerOf } from '../orders/orders.service.js';
import { ShippingService } from '../shipping/shipping.service.js';

/** Where the signed-in customer's last order goes, offered at the next checkout (#753). */
@Controller('me/last-delivery')
@Authenticated()
export class LastDeliveryController {
  constructor(
    @Inject(OrdersService) private readonly orders: OrdersService,
    @Inject(ShippingService) private readonly shipping: ShippingService,
  ) {}

  @Get()
  @ResponseSchema(lastDeliverySchema)
  async get(@CurrentUser() user: User): Promise<LastDelivery> {
    const pointId = await this.orders.lastPickupPointId(ownerOf(user));
    return { last: pointId === null ? null : await this.shipping.openPoint(pointId) };
  }
}
