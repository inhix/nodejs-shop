import { Module } from '@nestjs/common';

import { AccountOrdersController, GuestOrdersController } from './orders.controllers.js';
import { OrdersService } from './orders.service.js';

/**
 * Orders (#165). Other modules place orders and change their status through `OrdersService`
 * only; the status changes only through the state machine (ADR 0011).
 */
@Module({
  controllers: [AccountOrdersController, GuestOrdersController],
  providers: [OrdersService],
  exports: [OrdersService],
})
export class OrdersModule {}

/**
 * `OrdersService` for the worker process: no HTTP controllers (like `UsersJobsModule`). Jobs in
 * other modules change orders through it (#173).
 */
@Module({
  providers: [OrdersService],
  exports: [OrdersService],
})
export class OrdersJobsModule {}
