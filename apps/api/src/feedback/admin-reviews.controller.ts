import { Controller, Get, Header, HttpCode, HttpStatus, Inject, Post, Put } from '@nestjs/common';
import {
  adminReviewListQuerySchema,
  adminReviewListSchema,
  adminReviewSchema,
  approveReviewSchema,
  idParamsSchema,
  photoFileSchema,
  refuseReviewSchema,
  replyToReviewSchema,
  reviewPhotoQuerySchema,
} from '@shop/contracts';
import type {
  AdminReview,
  AdminReviewList,
  AdminReviewListQuery,
  ApproveReview,
  IdParams,
  RefuseReview,
  ReplyToReview,
  ReviewPhotoQuery,
  User,
} from '@shop/contracts';

import { CurrentUser, RequestId, RequirePermission } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody, ValidParams, ValidQuery } from '../http/validation.js';
import { ReviewModeration } from './review-moderation.service.js';

/** Staff check what customers say about products (#822). */
@Controller('admin')
@RequirePermission('feedback:moderate')
export class AdminReviewsController {
  constructor(@Inject(ReviewModeration) private readonly moderation: ReviewModeration) {}

  @Get('reviews')
  @ResponseSchema(adminReviewListSchema)
  list(
    @ValidQuery(adminReviewListQuerySchema) query: AdminReviewListQuery,
  ): Promise<AdminReviewList> {
    return this.moderation.list(query);
  }

  /** The picture itself. Checked every time, and nothing on the way may keep it (ADR 0060). */
  @Get('review-photos/:id')
  @Header('content-type', 'image/webp')
  @Header('cache-control', 'private, no-store')
  @ResponseSchema(photoFileSchema)
  async photo(
    @ValidParams(idParamsSchema) { id }: IdParams,
    @ValidQuery(reviewPhotoQuerySchema) { size }: ReviewPhotoQuery,
  ): Promise<Uint8Array> {
    return Buffer.from(await this.moderation.photo(id, size));
  }

  @Post('reviews/:id/approve')
  @HttpCode(HttpStatus.OK)
  @ResponseSchema(adminReviewSchema)
  approve(
    @CurrentUser() actor: User,
    @RequestId() requestId: string,
    @ValidParams(idParamsSchema) { id }: IdParams,
    @ValidBody(approveReviewSchema) body: ApproveReview,
  ): Promise<AdminReview> {
    return this.moderation.approve(id, body, { actorId: actor.id, requestId });
  }

  @Post('reviews/:id/refuse')
  @HttpCode(HttpStatus.OK)
  @ResponseSchema(adminReviewSchema)
  refuse(
    @CurrentUser() actor: User,
    @RequestId() requestId: string,
    @ValidParams(idParamsSchema) { id }: IdParams,
    @ValidBody(refuseReviewSchema) body: RefuseReview,
  ): Promise<AdminReview> {
    return this.moderation.refuse(id, body, { actorId: actor.id, requestId });
  }

  @Put('reviews/:id/reply')
  @ResponseSchema(adminReviewSchema)
  reply(
    @CurrentUser() actor: User,
    @RequestId() requestId: string,
    @ValidParams(idParamsSchema) { id }: IdParams,
    @ValidBody(replyToReviewSchema) body: ReplyToReview,
  ): Promise<AdminReview> {
    return this.moderation.reply(id, body, { actorId: actor.id, requestId });
  }
}
