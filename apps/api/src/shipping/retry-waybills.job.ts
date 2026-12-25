import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, asc, eq, lt, or, sql } from 'drizzle-orm';
import { z } from 'zod';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { OutboxService } from '../platform/outbox/outbox.service.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { abandoned, claimable, ShipmentsService } from './shipments.service.js';
import { shipmentFailed } from './shipping.events.js';
import { shipments } from './shipping.schema.js';
import { SHIPPING_PROVIDER } from './shipping-provider.js';
import type { ShippingProvider } from './shipping-provider.js';

const EVERY_MINUTES = 15;
const GIVE_UP_HOURS = 24;
/** Each try may take two minutes, and parcel tracking waits in the same queue. */
const MAX_UNANSWERED = 3;

/**
 * Waybills still waiting when `shipping.create_waybill` has used up its tries (about 21 minutes,
 * #470 S1): tried again every 15 minutes, and after 24 hours `failed`, with a staff alert.
 *
 * Every try goes through `ShipmentsService.process`, so it is safe beside the first job, and one
 * whose waybill Nova Poshta may already hold becomes `needs_check` instead (ADR 0020).
 */
@Injectable()
export class RetryWaybillsJob implements JobHandler<Record<string, never>> {
  readonly queue = 'shipping';
  readonly name = 'shipping.retry_waybills';
  readonly schema = z.object({}).strict();
  readonly schedule = { everyMs: EVERY_MINUTES * 60_000 };

  private readonly logger = new Logger(RetryWaybillsJob.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(SHIPPING_PROVIDER) private readonly provider: ShippingProvider | undefined,
    @Inject(ShipmentsService) private readonly shipments: ShipmentsService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
  ) {}

  async handle(): Promise<void> {
    if (this.provider?.canCreateWaybills === true) await this.tryAgain();
    await this.giveUpOnOld();
  }

  /** The longest untried first, so when a run stops early the next one starts with the others. */
  private async tryAgain(): Promise<void> {
    const waiting = await this.db
      .select({ id: shipments.id })
      .from(shipments)
      .where(
        and(
          or(eq(shipments.status, 'queued'), abandoned()),
          lt(shipments.createdAt, sql`now() - make_interval(mins => ${EVERY_MINUTES})`),
        ),
      )
      .orderBy(asc(shipments.updatedAt), asc(shipments.id));
    let unanswered = 0;
    for (const { id } of waiting) {
      if (await this.answered(id)) unanswered = 0;
      else unanswered += 1;
      if (unanswered === MAX_UNANSWERED) {
        this.logger.warn({ waiting: waiting.length }, 'Nova Poshta does not answer; waybills wait');
        return;
      }
    }
  }

  /** One try. False when Nova Poshta gave no answer, or something broke on the way. */
  private async answered(shipmentId: string): Promise<boolean> {
    try {
      const outcome = await this.shipments.process(shipmentId);
      return outcome !== 'queued' && outcome !== 'needs_check';
    } catch (error) {
      // One odd shipment must not stop the others; it is tried again and ends like them.
      this.logger.error({ shipmentId, err: error }, 'Could not try a waiting waybill');
      return false;
    }
  }

  private async giveUpOnOld(): Promise<void> {
    await this.db.transaction(async (tx) => {
      const old = await tx
        .update(shipments)
        .set({ status: 'failed', claimedUntil: null })
        .where(
          and(
            claimable(),
            lt(shipments.createdAt, sql`now() - make_interval(hours => ${GIVE_UP_HOURS})`),
          ),
        )
        .returning({ shipmentId: shipments.id, orderId: shipments.orderId });
      for (const ids of old) {
        await this.outbox.write(
          shipmentFailed,
          {
            aggregateType: 'shipment',
            aggregateId: ids.shipmentId,
            payload: { ...ids, reason: 'gave_up' },
          },
          tx,
        );
        this.logger.error(ids, 'Waybill not created in 24 hours; gave up, staff alerted');
      }
    });
  }
}
