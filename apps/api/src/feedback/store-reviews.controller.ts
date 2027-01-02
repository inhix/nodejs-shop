import { Controller, Get, Headers, HttpCode, HttpStatus, Inject, Post, Req } from '@nestjs/common';
import {
  imageContentTypeSchema,
  ORDER_TOKEN_HEADER,
  orderLocaleQuerySchema,
  orderParamsSchema,
  orderReviewsSchema,
  photoFileSchema,
  reviewRequestSchema,
  storeProductParamsSchema,
  storeReviewListQuerySchema,
  storeReviewListSchema,
  uploadedReviewPhotoSchema,
} from '@shop/contracts';
import type {
  OrderLocaleQuery,
  OrderParams,
  OrderReviews,
  ReviewRequest,
  StoreProductParams,
  StoreReviewList,
  StoreReviewListQuery,
  UploadedReviewPhoto,
} from '@shop/contracts';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';

import { Public } from '../http/access.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { clientKey } from '../http/rate-limit/client-key.js';
import { RATE_LIMITS } from '../http/rate-limit/policies.js';
import { RateLimiter } from '../http/rate-limit/rate-limiter.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody, ValidParams, ValidQuery } from '../http/validation.js';
import { ownerOf } from '../orders/orders.service.js';
import { secretTokenFrom } from '../platform/secret-token.js';
import { PrivatePhotos } from '../platform/storage/private-photos.js';
import { PublicReviews } from './public-reviews.service.js';
import { PurchaseProof } from './purchase-proof.service.js';
import { REVIEW_FOLDER } from './review-photo-files.js';
import { ReviewsService } from './reviews.service.js';

/** Reviews from customers and visitors (#822). Anybody may send one; staff decide what is shown. */
@Controller('store')
@Public()
export class StoreReviewsController {
  constructor(
    @Inject(ReviewsService) private readonly reviews: ReviewsService,
    @Inject(PublicReviews) private readonly shown: PublicReviews,
    @Inject(PurchaseProof) private readonly proof: PurchaseProof,
    @Inject(PrivatePhotos) private readonly photos: PrivatePhotos,
    @Inject(RateLimiter) private readonly rateLimiter: RateLimiter,
  ) {}

  @Get('products/:slug/reviews')
  @ResponseSchema(storeReviewListSchema)
  list(
    @ValidParams(storeProductParamsSchema) { slug }: StoreProductParams,
    @ValidQuery(storeReviewListQuerySchema) query: StoreReviewListQuery,
  ): Promise<StoreReviewList> {
    return this.shown.list(slug, query);
  }

  /** The body is the file. Its key is all the sender gets: the photo itself is shown to nobody. */
  @Post('review-photos')
  @ResponseSchema(uploadedReviewPhotoSchema)
  async sendPhoto(
    @Req() request: FastifyRequest,
    @ValidBody(photoFileSchema) file: Uint8Array,
  ): Promise<UploadedReviewPhoto> {
    const type = imageContentTypeSchema.safeParse(request.headers['content-type']);
    if (!type.success) throw new ProblemException(HttpStatus.UNSUPPORTED_MEDIA_TYPE);
    await this.rateLimiter.consume(RATE_LIMITS.reviewPhotosPerIp, clientKey(request.ip));
    return { key: await this.photos.receive(REVIEW_FOLDER, file, type.data) };
  }

  @Post('products/:slug/reviews')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ResponseSchema(z.undefined())
  async send(
    @Req() request: FastifyRequest,
    @ValidParams(storeProductParamsSchema) { slug }: StoreProductParams,
    // Checked before the limit, so a typing mistake does not use up a review.
    @ValidBody(reviewRequestSchema) body: ReviewRequest,
  ): Promise<void> {
    await this.rateLimiter.consume(RATE_LIMITS.reviewsPerIp, clientKey(request.ip));
    await this.reviews.submit(slug, body, request.auth?.user);
  }

  /** For the order's page: its customer by session, or a guest with the order's token. */
  @Get('orders/:id/reviews')
  @ResponseSchema(orderReviewsSchema)
  ofOrder(
    @Req() request: FastifyRequest,
    @ValidParams(orderParamsSchema) { id }: OrderParams,
    @ValidQuery(orderLocaleQuerySchema) { locale }: OrderLocaleQuery,
    @Headers(ORDER_TOKEN_HEADER) header: string | undefined,
  ): Promise<OrderReviews> {
    const orderToken = secretTokenFrom(header);
    const caller = {
      ...(request.auth === undefined ? {} : ownerOf(request.auth.user)),
      ...(orderToken === undefined ? {} : { orderToken }),
    };
    return this.proof.reviewable(id, caller, locale);
  }
}
