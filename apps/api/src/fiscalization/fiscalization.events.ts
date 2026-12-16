import { FISCAL_RECEIPT_KINDS } from '@shop/contracts';
import { z } from 'zod';

import { defineEvent } from '../platform/outbox/outbox-event.js';

/** The fiscalization module's events (ADR 0021): IDs and facts only (#157). */
const payloadSchema = z
  .object({
    receiptId: z.uuid(),
    orderId: z.uuid(),
    kind: z.enum(FISCAL_RECEIPT_KINDS),
    /** Checkbox's status or error code, or `total_mismatch` / `sale_receipt_failed`. */
    reason: z.string().max(200),
  })
  .strict();

export type FiscalReceiptEventPayload = z.infer<typeof payloadSchema>;

/** A receipt failed for good and waits for staff (#265): the staff alert consumes it. */
export const fiscalReceiptFailed = defineEvent('fiscal_receipt.failed', payloadSchema);
