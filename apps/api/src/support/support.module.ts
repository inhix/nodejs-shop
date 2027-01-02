import { Module } from '@nestjs/common';

import { UsersModule } from '../users/users.module.js';
import { AdminSupportController } from './admin-support.controller.js';
import { StoreSupportController } from './store-support.controller.js';
import { SupportMessagesService } from './support-messages.service.js';
import { SupportRequestsService } from './support-requests.service.js';
import { SupportRetentionJob } from './support-retention.job.js';

/** Customers writing to the shop (ADR 0049), and staff working through it (ADR 0057). */
@Module({
  imports: [UsersModule],
  controllers: [StoreSupportController, AdminSupportController],
  providers: [SupportMessagesService, SupportRequestsService],
})
export class SupportModule {}

/** For the worker: the clean-up, and the messages for the email to staff. */
@Module({
  providers: [SupportMessagesService, SupportRetentionJob],
  exports: [SupportMessagesService, SupportRetentionJob],
})
export class SupportJobsModule {}
