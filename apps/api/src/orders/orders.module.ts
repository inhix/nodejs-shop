import { Module } from '@nestjs/common';

import { CompleteDeliveredJob } from './complete-delivered.job.js';
import { AccountOrdersController, GuestOrdersController } from './orders.controllers.js';
import { OrdersService } from './orders.service.js';
import { SalesReader } from './sales.reader.js';
import { SealedTokenCleanupJob } from './sealed-token-cleanup.job.js';
import { StaffNotesService } from './staff-notes.service.js';

/**
 * Orders (#165). Other modules place orders and change their status through `OrdersService`
 * only; the status changes only through the state machine (ADR 0011).
 */
@Module({
  controllers: [AccountOrdersController, GuestOrdersController],
  providers: [OrdersService, SalesReader, StaffNotesService],
  exports: [OrdersService, SalesReader, StaffNotesService],
})
export class OrdersModule {}

/**
 * `OrdersService` for the worker process: no HTTP controllers (like `UsersJobsModule`). Jobs in
 * other modules change orders through it (#173).
 */
@Module({
  providers: [OrdersService, SealedTokenCleanupJob, CompleteDeliveredJob],
  exports: [OrdersService, SealedTokenCleanupJob, CompleteDeliveredJob],
})
export class OrdersJobsModule {}
