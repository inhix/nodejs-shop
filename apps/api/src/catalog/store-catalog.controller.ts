import { Controller, Get, Inject } from '@nestjs/common';
import {
  productDetailSchema,
  storeCategoryListSchema,
  storeLocaleQuerySchema,
  storeProductFacetsQuerySchema,
  storeProductFacetsSchema,
  storeProductListQuerySchema,
  storeProductListSchema,
  storeProductParamsSchema,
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
} from '@shop/contracts';

import { Public } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidParams, ValidQuery } from '../http/validation.js';
import { StoreCatalogService } from './store-catalog.service.js';

/** The storefront's public catalog (#80). Called by the Next.js server, rate-limited per IP. */
@Controller('store')
@Public()
export class StoreCatalogController {
  constructor(@Inject(StoreCatalogService) private readonly service: StoreCatalogService) {}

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

  @Get('products/:slug')
  @ResponseSchema(productDetailSchema)
  product(
    @ValidParams(storeProductParamsSchema) params: StoreProductParams,
    @ValidQuery(storeLocaleQuerySchema) query: StoreLocaleQuery,
  ): Promise<ProductDetail> {
    return this.service.product(params.slug, query.locale);
  }
}
