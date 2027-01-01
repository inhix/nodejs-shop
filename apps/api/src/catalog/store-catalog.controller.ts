import { Controller, Get, Inject, Req } from '@nestjs/common';
import {
  categoryDetailSchema,
  productDetailSchema,
  storeCategoryListSchema,
  storeCategoryParamsSchema,
  storeLocaleQuerySchema,
  storeProductFacetsQuerySchema,
  storeProductFacetsSchema,
  storePopularFabricsSchema,
  storeProductAddressesSchema,
  storeSalesSchema,
  storePopularSearchesSchema,
  storeProductListQuerySchema,
  storeProductListSchema,
  storeProductParamsSchema,
  storeSuggestionsQuerySchema,
  storeSuggestionsSchema,
} from '@shop/contracts';
import type {
  CategoryDetail,
  ProductDetail,
  StoreCategoryList,
  StoreCategoryParams,
  StoreLocaleQuery,
  StorePopularFabrics,
  StoreProductAddresses,
  StoreSales,
  StorePopularSearches,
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
import { PopularSearchesService } from './popular-searches.service.js';
import { searchesOrFilters, StoreCatalogService } from './store-catalog.service.js';

/** The storefront's public catalog (#80). Called by the Next.js server, rate-limited per IP. */
@Controller('store')
@Public()
export class StoreCatalogController {
  constructor(
    @Inject(StoreCatalogService) private readonly service: StoreCatalogService,
    @Inject(PopularSearchesService) private readonly searches: PopularSearchesService,
    @Inject(RateLimiter) private readonly rateLimiter: RateLimiter,
  ) {}

  @Get('categories')
  @ResponseSchema(storeCategoryListSchema)
  categories(
    @ValidQuery(storeLocaleQuerySchema) query: StoreLocaleQuery,
  ): Promise<StoreCategoryList> {
    return this.service.categories(query.locale);
  }

  @Get('categories/:slug')
  @ResponseSchema(categoryDetailSchema)
  category(
    @ValidParams(storeCategoryParamsSchema) params: StoreCategoryParams,
    @ValidQuery(storeLocaleQuerySchema) query: StoreLocaleQuery,
  ): Promise<CategoryDetail> {
    return this.service.category(params.slug, query.locale);
  }

  @Get('products')
  @ResponseSchema(storeProductListSchema)
  async products(
    @ValidQuery(storeProductListQuerySchema) query: StoreProductListQuery,
    @Req() request: FastifyRequest,
  ): Promise<StoreProductList> {
    await this.limitSearches(query, request);
    const list = await this.service.products(query);
    // A search that found something counts towards the popular ones (ADR 0035); its next pages
    // do not. Not awaited: the customer never waits for it, and it never throws.
    if (query.q !== undefined && query.cursor === undefined && list.total > 0) {
      void this.searches.count({ q: query.q, locale: query.locale, ip: request.ip });
    }
    return list;
  }

  /**
   * The catalog filters' counts (ADR 0033). Not under `products/`: a product whose slug is
   * `facets` would be shadowed by it.
   */
  @Get('facets')
  @ResponseSchema(storeProductFacetsSchema)
  async facets(
    @ValidQuery(storeProductFacetsQuerySchema) query: StoreProductFacetsQuery,
    @Req() request: FastifyRequest,
  ): Promise<StoreProductFacets> {
    await this.limitSearches(query, request);
    return this.service.facets(query);
  }

  /** Browsing by category is not counted: only the general limit applies to it. */
  private async limitSearches(
    query: StoreProductFacetsQuery,
    request: FastifyRequest,
  ): Promise<void> {
    if (!searchesOrFilters(query)) return;
    await this.rateLimiter.consume(RATE_LIMITS.catalogSearchesPerIp, clientKey(request.ip));
  }

  /** The search panel while a customer types (#395). */
  @Get('suggestions')
  @ResponseSchema(storeSuggestionsSchema)
  async suggestions(
    @ValidQuery(storeSuggestionsQuerySchema) query: StoreSuggestionsQuery,
    @Req() request: FastifyRequest,
  ): Promise<StoreSuggestions> {
    await this.rateLimiter.consume(RATE_LIMITS.suggestionsPerIp, clientKey(request.ip));
    return {
      searches: await this.searches.suggested(query.q, query.locale),
      ...(await this.service.suggestions(query)),
    };
  }

  /** "Часто шукають" (ADR 0035). */
  @Get('popular-searches')
  @ResponseSchema(storePopularSearchesSchema)
  popularSearches(
    @ValidQuery(storeLocaleQuerySchema) query: StoreLocaleQuery,
  ): Promise<StorePopularSearches> {
    return this.searches.popular(query.locale);
  }

  /** "Популярні тканини" (ADR 0036). */
  @Get('popular-fabrics')
  @ResponseSchema(storePopularFabricsSchema)
  popularFabrics(
    @ValidQuery(storeLocaleQuerySchema) query: StoreLocaleQuery,
  ): Promise<StorePopularFabrics> {
    return this.service.popularFabrics(query.locale);
  }

  /** Not under `products/`, like `facets`. */
  @Get('product-addresses')
  @ResponseSchema(storeProductAddressesSchema)
  productAddresses(): Promise<StoreProductAddresses> {
    return this.service.productAddresses();
  }

  @Get('sales')
  @ResponseSchema(storeSalesSchema)
  sales(): Promise<StoreSales> {
    return this.service.sales();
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
