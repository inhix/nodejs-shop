import { Module } from '@nestjs/common';

import { SettingsJobsModule } from '../settings/settings.module.js';
import { UsersModule } from '../users/users.module.js';
import { AdminSupportController } from './admin-support.controller.js';
import { StoreSupportController } from './store-support.controller.js';
import { SupportAlertsService } from './support-alerts.service.js';
import { SupportMessagesService } from './support-messages.service.js';
import { SupportReminderJob } from './support-reminder.job.js';
import { SupportRequestsService } from './support-requests.service.js';
import { SupportRetentionJob } from './support-retention.job.js';

/** Customers writing to the shop (ADR 0049), and staff working through it (ADR 0057). */
@Module({
  imports: [UsersModule],
  controllers: [StoreSupportController, AdminSupportController],
  providers: [SupportMessagesService, SupportRequestsService],
})
export class SupportModule {}

/** For the worker: the clean-up, the reminder, and what alerts and emails to staff need. */
@Module({
  imports: [SettingsJobsModule],
  providers: [
    SupportMessagesService,
    SupportAlertsService,
    SupportReminderJob,
    SupportRetentionJob,
  ],
  exports: [SupportMessagesService, SupportAlertsService, SupportReminderJob, SupportRetentionJob],
})
export class SupportJobsModule {}
