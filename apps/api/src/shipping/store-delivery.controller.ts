import { Controller, Get, Inject } from '@nestjs/common';
import {
  deliveryCityListSchema,
  pickupPointListSchema,
  storeCitySearchQuerySchema,
  storePickupPointListQuerySchema,
} from '@shop/contracts';
import type {
  DeliveryCityList,
  PickupPointList,
  StoreCitySearchQuery,
  StorePickupPointListQuery,
} from '@shop/contracts';

import { Public } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidQuery } from '../http/validation.js';
import { StoreDeliveryService } from './store-delivery.service.js';

/** The storefront's delivery picker (#243). Public, rate-limited per IP like all of `/store`. */
@Controller('store/delivery')
@Public()
export class StoreDeliveryController {
  constructor(@Inject(StoreDeliveryService) private readonly service: StoreDeliveryService) {}

  @Get('cities')
  @ResponseSchema(deliveryCityListSchema)
  cities(
    @ValidQuery(storeCitySearchQuerySchema) query: StoreCitySearchQuery,
  ): Promise<DeliveryCityList> {
    return this.service.cities(query);
  }

  @Get('points')
  @ResponseSchema(pickupPointListSchema)
  points(
    @ValidQuery(storePickupPointListQuerySchema) query: StorePickupPointListQuery,
  ): Promise<PickupPointList> {
    return this.service.points(query);
  }
}
