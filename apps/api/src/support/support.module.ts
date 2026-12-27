import { Module } from '@nestjs/common';

import { StoreSupportController } from './store-support.controller.js';
import { SupportMessagesService } from './support-messages.service.js';
import { SupportRetentionJob } from './support-retention.job.js';

/** Customers writing to the shop (ADR 0049): the form on the contacts page for now. */
@Module({
  controllers: [StoreSupportController],
  providers: [SupportMessagesService],
})
export class SupportModule {}

/** For the worker: the clean-up, and the messages for the email to staff. */
@Module({
  providers: [SupportMessagesService, SupportRetentionJob],
  exports: [SupportMessagesService, SupportRetentionJob],
})
export class SupportJobsModule {}
