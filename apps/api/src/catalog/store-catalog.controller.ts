import { Controller, Get, Inject, Req } from '@nestjs/common';
import {
  productDetailSchema,
  storeCategoryListSchema,
  storeLocaleQuerySchema,
  storeProductFacetsQuerySchema,
  storeProductFacetsSchema,
  storeProductListQuerySchema,
  storeProductListSchema,
  storeProductParamsSchema,
  storeSuggestionsQuerySchema,
  storeSuggestionsSchema,
} from '@shop/contracts';
import type {
  ProductDetail,
  StoreCategoryList,
  StoreLocaleQuery,
  StoreProductFacets,
  StoreProductFacetsQuery,
  StoreProductList,
  StoreProductListQuery,
  StoreProductParams,
  StoreSuggestions,
  StoreSuggestionsQuery,
} from '@shop/contracts';
import type { FastifyRequest } from 'fastify';

import { clientKey } from '../http/rate-limit/client-key.js';
import { RATE_LIMITS } from '../http/rate-limit/policies.js';
import { RateLimiter } from '../http/rate-limit/rate-limiter.js';
import { Public } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidParams, ValidQuery } from '../http/validation.js';
import { StoreCatalogService } from './store-catalog.service.js';

/** The storefront's public catalog (#80). Called by the Next.js server, rate-limited per IP. */
@Controller('store')
@Public()
export class StoreCatalogController {
  constructor(
    @Inject(StoreCatalogService) private readonly service: StoreCatalogService,
    @Inject(RateLimiter) private readonly rateLimiter: RateLimiter,
  ) {}

  @Get('categories')
  @ResponseSchema(storeCategoryListSchema)
  categories(
    @ValidQuery(storeLocaleQuerySchema) query: StoreLocaleQuery,
  ): Promise<StoreCategoryList> {
    return this.service.categories(query.locale);
  }

  @Get('products')
  @ResponseSchema(storeProductListSchema)
  products(
    @ValidQuery(storeProductListQuerySchema) query: StoreProductListQuery,
  ): Promise<StoreProductList> {
    return this.service.products(query);
  }

  /**
   * The catalog filters' counts (ADR 0033). Not under `products/`: a product whose slug is
   * `facets` would be shadowed by it.
   */
  @Get('facets')
  @ResponseSchema(storeProductFacetsSchema)
  facets(
    @ValidQuery(storeProductFacetsQuerySchema) query: StoreProductFacetsQuery,
  ): Promise<StoreProductFacets> {
    return this.service.facets(query);
  }

  /** The search panel while a customer types (#395). */
  @Get('suggestions')
  @ResponseSchema(storeSuggestionsSchema)
  async suggestions(
    @ValidQuery(storeSuggestionsQuerySchema) query: StoreSuggestionsQuery,
    @Req() request: FastifyRequest,
  ): Promise<StoreSuggestions> {
    await this.rateLimiter.consume(RATE_LIMITS.suggestionsPerIp, clientKey(request.ip));
    return this.service.suggestions(query);
  }

  @Get('products/:slug')
  @ResponseSchema(productDetailSchema)
  product(
    @ValidParams(storeProductParamsSchema) params: StoreProductParams,
    @ValidQuery(storeLocaleQuerySchema) query: StoreLocaleQuery,
  ): Promise<ProductDetail> {
    return this.service.product(params.slug, query.locale);
  }
}
