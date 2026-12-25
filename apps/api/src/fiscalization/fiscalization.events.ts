import { FISCAL_RECEIPT_KINDS } from '@shop/contracts';
import { z } from 'zod';

import { defineEvent } from '../platform/outbox/outbox-event.js';

/** The fiscalization module's events (ADR 0021): IDs and facts only (#157). */
const payloadSchema = z
  .object({
    receiptId: z.uuid(),
    orderId: z.uuid(),
    kind: z.enum(FISCAL_RECEIPT_KINDS),
    /** The payment of a sale receipt; null for a return. Events written before #569 lack it. */
    paymentId: z.uuid().nullish(),
    /** Checkbox's status or error code, or `total_mismatch` / `sale_receipt_failed`. */
    reason: z.string().max(200),
  })
  .strict();

export type FiscalReceiptEventPayload = z.infer<typeof payloadSchema>;

/** A receipt failed for good and waits for staff (#265): the staff alert consumes it. */
export const fiscalReceiptFailed = defineEvent('fiscal_receipt.failed', payloadSchema);

/** Receipts one alert lists; `total` counts them all. */
export const MAX_OVERDUE_LISTED = 50;

const overduePayloadSchema = z
  .object({
    total: z.int().positive(),
    receipts: z
      .array(
        z
          .object({
            orderNumber: z.int().nullable(),
            kind: z.enum(FISCAL_RECEIPT_KINDS),
            /** Checkbox's code, or the class of our own error. */
            reason: z.string().max(200),
            /** The shop has stopped trying, and Checkbox does not have it: staff issue it. */
            givenUp: z.boolean(),
          })
          .strict(),
      )
      .min(1)
      .max(MAX_OVERDUE_LISTED),
  })
  .strict();

export type FiscalReceiptsOverduePayload = z.infer<typeof overduePayloadSchema>;

/** The morning report of receipts still missing (#472 T3): one staff alert for all of them. */
export const fiscalReceiptsOverdue = defineEvent('fiscal_receipt.overdue', overduePayloadSchema);
