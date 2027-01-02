import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';

import { CatalogModule } from '../catalog/catalog.module.js';
import type { AppConfig } from '../config/config.js';
import { OrdersModule } from '../orders/orders.module.js';
import { TokenSealer } from '../platform/sealed-token.js';
import { AdminReviewsController } from './admin-reviews.controller.js';
import { PublicReviews } from './public-reviews.service.js';
import { PurchaseProof, REVIEW_SEALER } from './purchase-proof.service.js';
import { ReviewCleanupJob } from './review-cleanup.job.js';
import { ReviewErasure } from './review-erasure.service.js';
import { ReviewModeration } from './review-moderation.service.js';
import { ReviewPhotoFiles } from './review-photo-files.js';
import { RedrawReviewPhotosJob, SettleReviewPhotosJob } from './review-photos.job.js';
import { ReviewsService } from './reviews.service.js';
import { StoreReviewsController } from './store-reviews.controller.js';

/** On its own, so that deleting an account can use it without the rest (ADR 0059). */
@Module({
  providers: [ReviewPhotoFiles, ReviewErasure],
  exports: [ReviewPhotoFiles, ReviewErasure],
})
export class ReviewErasureModule {}

/** What customers say about products (#822, ADR 0059): reviews for now, questions later. */
@Module({})
export class FeedbackModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: FeedbackModule,
      imports: [CatalogModule, OrdersModule, ReviewErasureModule],
      controllers: [StoreReviewsController, AdminReviewsController],
      providers: [
        ReviewsService,
        PublicReviews,
        ReviewModeration,
        PurchaseProof,
        {
          provide: REVIEW_SEALER,
          useValue: TokenSealer.fromBase64(config.ORDER_TOKEN_KEY, config.ORDER_TOKEN_KEY_PREVIOUS),
        },
      ],
    };
  }
}

/** For the worker: photos drawn anew, published and deleted, and the daily clean-up. */
@Module({
  imports: [ReviewErasureModule],
  providers: [RedrawReviewPhotosJob, SettleReviewPhotosJob, ReviewCleanupJob],
  exports: [RedrawReviewPhotosJob, SettleReviewPhotosJob, ReviewCleanupJob],
})
export class FeedbackJobsModule {}
