import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import {
  addCartItemRequestSchema,
  addCartSampleRequestSchema,
  cartItemParamsSchema,
  cartSchema,
  storeLocaleQuerySchema,
  updateCartItemRequestSchema,
} from '@shop/contracts';
import type {
  AddCartItemRequest,
  AddCartSampleRequest,
  Cart,
  CartItemParams,
  StoreLocaleQuery,
  UpdateCartItemRequest,
} from '@shop/contracts';
import type { FastifyRequest } from 'fastify';

import { Public } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody, ValidParams, ValidQuery } from '../http/validation.js';
import { CurrentCartOwner } from './cart-owner.js';
import { CartService } from './cart.service.js';
import type { CartOwner } from './cart.service.js';

/**
 * The caller's cart (#159). Public: guests have carts too. Each call reaches only the caller's
 * own cart (their session, or their token), so there is no cart ID to guess.
 */
@Controller('store/cart')
@Public()
export class StoreCartController {
  constructor(@Inject(CartService) private readonly service: CartService) {}

  @Get()
  @ResponseSchema(cartSchema)
  get(
    @CurrentCartOwner() owner: CartOwner,
    @ValidQuery(storeLocaleQuerySchema) query: StoreLocaleQuery,
  ): Promise<Cart> {
    return this.service.get(owner, query.locale);
  }

  @Post('items')
  @HttpCode(HttpStatus.OK)
  @ResponseSchema(cartSchema)
  addItem(
    @Req() request: FastifyRequest,
    @CurrentCartOwner() owner: CartOwner,
    @ValidQuery(storeLocaleQuerySchema) query: StoreLocaleQuery,
    @ValidBody(addCartItemRequestSchema) body: AddCartItemRequest,
  ): Promise<Cart> {
    return this.service.addItem(owner, body, query.locale, request.ip);
  }

  @Patch('items/:variantId')
  @ResponseSchema(cartSchema)
  updateItem(
    @CurrentCartOwner() owner: CartOwner,
    @ValidParams(cartItemParamsSchema) params: CartItemParams,
    @ValidQuery(storeLocaleQuerySchema) query: StoreLocaleQuery,
    @ValidBody(updateCartItemRequestSchema) body: UpdateCartItemRequest,
  ): Promise<Cart> {
    return this.service.updateItem(owner, params.variantId, body, query.locale);
  }

  @Delete('items/:variantId')
  @ResponseSchema(cartSchema)
  removeItem(
    @CurrentCartOwner() owner: CartOwner,
    @ValidParams(cartItemParamsSchema) params: CartItemParams,
    @ValidQuery(storeLocaleQuerySchema) query: StoreLocaleQuery,
  ): Promise<Cart> {
    return this.service.removeItem(owner, params.variantId, query.locale);
  }

  /** One 10×10 cm sample of a fabric's colour (ADR 0034). */
  @Post('samples')
  @HttpCode(HttpStatus.OK)
  @ResponseSchema(cartSchema)
  addSample(
    @Req() request: FastifyRequest,
    @CurrentCartOwner() owner: CartOwner,
    @ValidQuery(storeLocaleQuerySchema) query: StoreLocaleQuery,
    @ValidBody(addCartSampleRequestSchema) body: AddCartSampleRequest,
  ): Promise<Cart> {
    return this.service.addSample(owner, body.variantId, query.locale, request.ip);
  }

  @Delete('samples/:variantId')
  @ResponseSchema(cartSchema)
  removeSample(
    @CurrentCartOwner() owner: CartOwner,
    @ValidParams(cartItemParamsSchema) params: CartItemParams,
    @ValidQuery(storeLocaleQuerySchema) query: StoreLocaleQuery,
  ): Promise<Cart> {
    return this.service.removeItem(owner, params.variantId, query.locale, 'sample');
  }
}
