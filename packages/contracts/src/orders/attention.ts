import { z } from 'zod';

import { moneySchema } from '../catalog/catalog.js';
import { paginatedSchema } from '../common/pagination.js';
import { adminOrderSummarySchema } from './admin-orders.js';

/**
 * What can wait for a person (#477 V3), each kind found by the module that owns the data:
 *
 * - `refunded_outside`, `transfer_due`, `refund_refused`, `refund_unconfirmed`, `receipt_failed`: as
 *   in `ORDER_PROBLEM_FILTERS`;
 * - `waybill_failed`: Nova Poshta refused the waybill of an order being packed, or did not answer
 *   for a day;
 * - `waybill_needs_check`: Nova Poshta may have made it without telling;
 * - `waybill_delayed`: asked for over `WAYBILL_DELAYED_MINUTES` ago, and still not made;
 * - `waybill_lost`: Nova Poshta lost the parcel;
 * - `parcel_untracked`: tracking has stopped, so only staff can say how the parcel ended (#571);
 * - `waybill_of_cancelled`: the order is cancelled, but its waybill is not.
 */
export const ATTENTION_KINDS = [
  'refunded_outside',
  'transfer_due',
  'refund_refused',
  'refund_unconfirmed',
  'receipt_failed',
  'waybill_failed',
  'waybill_needs_check',
  'waybill_delayed',
  'waybill_lost',
  'parcel_untracked',
  'waybill_of_cancelled',
] as const;

const attentionKindSchema = z.enum(ATTENTION_KINDS).meta({
  id: 'AttentionKind',
  description:
    'What waits for a person: `refunded_outside` (the money was returned in the provider’s cabinet, do not send the order), `transfer_due` (a bank transfer to send), `refund_refused` (the bank refused the refund), `refund_unconfirmed` (LiqPay has not confirmed a refund for 14 days), `receipt_failed` (a fiscal receipt failed in the last 30 days), `waybill_failed` (not made), `waybill_needs_check` (Nova Poshta may have made it), `waybill_delayed` (asked for over 30 minutes ago, not made yet), `waybill_lost` (the parcel is lost), `parcel_untracked` (the shop no longer tracks the parcel), `waybill_of_cancelled` (a cancelled order still has one).',
});

export type AttentionKind = z.infer<typeof attentionKindSchema>;

export const attentionItemSchema = z
  .object({
    /** The payment, refund, receipt or shipment it is about; unique in the list. */
    id: z.uuid(),
    kind: attentionKindSchema,
    /** Since when it waits. */
    since: z.iso.datetime({ offset: true }),
    /** The money it is about; null for a waybill. */
    amount: moneySchema.nullable(),
    order: adminOrderSummarySchema.pick({ id: true, number: true, status: true }).extend({
      customer: adminOrderSummarySchema.shape.customer.pick({ lastName: true, firstName: true }),
    }),
  })
  .meta({ id: 'AttentionItem' });

export type AttentionItem = z.infer<typeof attentionItemSchema>;

/** `GET /admin/attention`, the longest waiting first. */
export const attentionListSchema = paginatedSchema(attentionItemSchema).meta({
  id: 'AttentionList',
});

export type AttentionList = z.infer<typeof attentionListSchema>;
