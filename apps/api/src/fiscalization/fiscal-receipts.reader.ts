import { Inject, Injectable } from '@nestjs/common';
import type { AdminFiscalReceipt } from '@shop/contracts';
import { asc, eq } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { fiscalReceipts } from './fiscalization.schema.js';

/** Reads receipts for the staff order view (#261); the API never issues them (the worker does). */
@Injectable()
export class FiscalReceiptsReader {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  async receiptsForOrder(orderId: string): Promise<AdminFiscalReceipt[]> {
    const rows = await this.db
      .select()
      .from(fiscalReceipts)
      .where(eq(fiscalReceipts.orderId, orderId))
      .orderBy(asc(fiscalReceipts.createdAt), asc(fiscalReceipts.id));
    return rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      status: row.status,
      amount: { amount: row.amount, currency: 'UAH' },
      paymentId: row.paymentId,
      refundId: row.refundId,
      fiscalCode: row.fiscalCode,
      taxUrl: row.taxUrl,
      issuedAt: row.issuedAt?.toISOString() ?? null,
      failureReason: row.failureReason,
      createdAt: row.createdAt.toISOString(),
    }));
  }
}
