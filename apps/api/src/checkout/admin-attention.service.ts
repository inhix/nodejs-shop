import { Inject, Injectable } from '@nestjs/common';
import type { AttentionList, PaginationQuery } from '@shop/contracts';
import { z } from 'zod';

import { FiscalReceiptsReader } from '../fiscalization/fiscal-receipts.reader.js';
import { decodeCursor, encodeCursor } from '../http/cursor.js';
import { OrdersService } from '../orders/orders.service.js';
import { RefundsService } from '../payments/refunds.service.js';
import { ShipmentsService } from '../shipping/shipments.service.js';

const cursorSchema = z.strictObject({ since: z.iso.datetime(), id: z.uuid() });

type Position = z.infer<typeof cursorSchema>;

/** Longest waiting first; the ID decides between two of the same moment. */
function compare(a: Position, b: Position): number {
  if (a.since !== b.since) return a.since < b.since ? -1 : 1;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

/**
 * The "Потребують уваги" list (#477 V3). Each module says what of its own waits for a person;
 * there are few such things at a time, so they are all read, sorted together and then cut into a
 * page. A page starts after the last one's (since, ID), so solved ones never shift it.
 */
@Injectable()
export class AdminAttentionService {
  constructor(
    @Inject(RefundsService) private readonly refunds: RefundsService,
    @Inject(FiscalReceiptsReader) private readonly receipts: FiscalReceiptsReader,
    @Inject(ShipmentsService) private readonly shipments: ShipmentsService,
    @Inject(OrdersService) private readonly orders: OrdersService,
  ) {}

  async list({ limit, cursor }: PaginationQuery): Promise<AttentionList> {
    const after = cursor === undefined ? undefined : decodeCursor(cursor, cursorSchema);
    const found = await Promise.all([
      this.refunds.needingStaff(),
      this.receipts.needingStaff(),
      this.shipments.needingStaff(),
    ]);
    const waiting = found
      .flat()
      .map((item) => ({ ...item, since: item.since.toISOString() }))
      .filter((item) => after === undefined || compare(item, after) > 0)
      .sort(compare);
    const page = waiting.slice(0, limit);
    const last = page.at(-1);
    const ids = [...new Set(page.map((item) => item.orderId))];
    const orders = await this.orders.adminList({ ids, limit: ids.length });
    const byId = new Map(orders.items.map((order) => [order.id, order]));
    return {
      items: page.map(({ id, kind, since, amount, orderId }) => {
        const order = byId.get(orderId);
        // Orders are never deleted, and every source's order_id is a foreign key.
        if (order === undefined) throw new Error(`No order ${orderId}`);
        return {
          id,
          kind,
          since,
          amount: amount === null ? null : { amount, currency: 'UAH' },
          order: {
            id: order.id,
            number: order.number,
            status: order.status,
            customer: order.customer,
          },
        };
      }),
      nextCursor:
        waiting.length > page.length && last !== undefined
          ? encodeCursor({ since: last.since, id: last.id })
          : null,
    };
  }
}
