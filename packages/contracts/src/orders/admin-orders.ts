import { z } from 'zod';

import { moneySchema } from '../catalog/catalog.js';
import { namePartSchema } from '../checkout/checkout.js';
import { uuidInputSchema } from '../common/ids.js';
import { paginatedSchema, paginationQuerySchema } from '../common/pagination.js';
import { lineTextSchema, longTextSchema } from '../common/text.js';
import { FISCAL_RECEIPT_KINDS, FISCAL_RECEIPT_STATUSES } from '../fiscalization/fiscalization.js';
import { localeSchema } from '../common/localized-text.js';
import { timeInputSchema } from '../common/time.js';
import { adminShipmentSchema } from '../shipping/shipping.js';
import {
  EXCESS_REASONS,
  PAYMENT_PROVIDERS,
  paymentStatusSchema,
  REFUND_METHODS,
  REFUND_REASONS,
  REFUND_STATUSES,
} from '../payments/payments.js';
import {
  orderActorSchema,
  orderStatusSchema,
  ORDER_STATUSES,
  paymentMethodSchema,
} from './order-status.js';
import { orderSchema } from './orders.js';

/**
 * Staff's orders API (#247), under `/admin/orders`: `orders:read` to look, `orders:write` to
 * act. Staff see the customer's contact details, the payments and who changed what.
 */

/** `status=paid,confirmed`: one or more statuses, comma-separated. */
const statusListSchema = z
  .string()
  .max(200)
  .transform((value, context) => {
    const parsed = z.array(orderStatusSchema).safeParse(
      value
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part !== ''),
    );
    if (!parsed.success || parsed.data.length === 0) {
      context.addIssue({ code: 'custom', message: `Statuses: ${ORDER_STATUSES.join(', ')}` });
      return z.NEVER;
    }
    return [...new Set(parsed.data)];
  })
  .meta({ description: `One or more of ${ORDER_STATUSES.join(', ')}, comma-separated.` });

/**
 * Orders by where their waybill stands (#438), for orders being packed or on their way:
 *
 * - `none`: being packed, with no waybill (or a deleted one);
 * - `ready`: the waybill is made, or was asked for just now, and the parcel is still with the shop;
 * - `attention`: Nova Poshta refused it, has not made it for `WAYBILL_DELAYED_MINUTES`, may have
 *   made it without telling, or lost the parcel; or the order is cancelled and its waybill is not;
 * - `moving`: the parcel is with Nova Poshta, on its way there or back.
 */
export const WAYBILL_FILTERS = ['none', 'ready', 'attention', 'moving'] as const;

export const waybillFilterSchema = z.enum(WAYBILL_FILTERS).meta({
  id: 'WaybillFilter',
  description:
    'Orders by waybill: `none` (being packed, no waybill), `ready` (made or just asked for, not handed over), `attention` (refused, delayed, unconfirmed or lost, no longer tracked, or left on a cancelled order), `moving` (with Nova Poshta).',
});

export type WaybillFilter = z.infer<typeof waybillFilterSchema>;

/**
 * Orders with money trouble (#493, docs/runbooks/money-problems.md):
 *
 * - `refunded_outside`: not sent yet, and somebody returned its money in the provider's cabinet;
 * - `transfer_due`: staff still have to send the refund from the bank and record it;
 * - `refund_refused`: the bank refused the refund, and no other one is open or done;
 * - `refund_unconfirmed`: LiqPay pays the refund from later payments and has not confirmed it in 14
 *   days, so staff check and confirm it;
 * - `excess_payment`: money taken twice or too late, and not given back yet;
 * - `receipt_failed`: a fiscal receipt failed in the last 30 days, and nobody has recorded one
 *   issued by hand (#433 R3).
 */
export const ORDER_PROBLEM_FILTERS = [
  'refunded_outside',
  'transfer_due',
  'refund_refused',
  'refund_unconfirmed',
  'excess_payment',
  'receipt_failed',
] as const;

export const orderProblemFilterSchema = z.enum(ORDER_PROBLEM_FILTERS).meta({
  id: 'OrderProblemFilter',
  description:
    'Orders with money trouble: `refunded_outside` (not sent yet, money returned in the provider’s cabinet), `transfer_due` (a bank transfer staff still have to send), `refund_refused` (the bank refused the refund), `refund_unconfirmed` (LiqPay has not confirmed it for 14 days), `excess_payment` (money taken twice or too late, not given back yet), `receipt_failed` (a fiscal receipt failed in the last 30 days, and none issued by hand is recorded).',
});

export type OrderProblemFilter = z.infer<typeof orderProblemFilterSchema>;

export const adminOrderListQuerySchema = paginationQuerySchema.extend({
  status: statusListSchema.optional(),
  paymentMethod: paymentMethodSchema.optional(),
  /** Placed at or after this moment. */
  placedFrom: timeInputSchema.optional(),
  /** Placed before this moment. */
  placedTo: timeInputSchema.optional(),
  /** An exact order number, a phone (any Ukrainian spelling), or an exact email. */
  q: z.string().trim().min(1).max(254).optional(),
  waybill: waybillFilterSchema.optional(),
  problem: orderProblemFilterSchema.optional(),
  /** Placed from this account (#482); not the same person's guest orders. */
  userId: uuidInputSchema.optional(),
});

export type AdminOrderListQuery = z.infer<typeof adminOrderListQuerySchema>;

const adminCustomerSchema = z
  .object({
    lastName: z.string(),
    firstName: z.string(),
    paternalName: z.string().nullable(),
    email: z.string(),
    phone: z.string(),
    /** The customer's account; null for a guest order. */
    userId: z.uuid().nullable(),
  })
  .meta({ id: 'AdminOrderCustomer' });

export const adminOrderSummarySchema = z
  .object({
    id: z.uuid(),
    number: z.int(),
    status: orderStatusSchema,
    paymentMethod: paymentMethodSchema,
    placedAt: z.iso.datetime({ offset: true }),
    total: moneySchema,
    /** Pieces across all lines, plus one for each fabric line (ADR 0032). */
    itemCount: z.int().min(1),
    customer: adminCustomerSchema.pick({ lastName: true, firstName: true, phone: true }),
    /** Whether the customer wrote a note (#705), so staff open the order before they cut. */
    hasCustomerNote: z.boolean(),
    /** Staff wrote a note about it that is not deleted (#705). */
    hasStaffNote: z.boolean(),
    /** The delivery city; null for orders placed before pickup points (#245). */
    city: z.string().nullable(),
    /** The latest waybill (#438); null before one is requested. */
    shipment: adminShipmentSchema
      .pick({ status: true, waybillNumber: true, carrierStatus: true })
      .nullable(),
  })
  .meta({ id: 'AdminOrderSummary' });

export type AdminOrderSummary = z.infer<typeof adminOrderSummarySchema>;

export const adminOrderListSchema = paginatedSchema(adminOrderSummarySchema).meta({
  id: 'AdminOrderList',
});

export type AdminOrderList = z.infer<typeof adminOrderListSchema>;

export const adminPaymentSchema = z
  .object({
    id: z.uuid(),
    method: paymentMethodSchema,
    provider: z.enum(PAYMENT_PROVIDERS),
    status: paymentStatusSchema,
    amount: moneySchema,
    /** The provider's ID for it, to find it in the monobank or LiqPay cabinet; null until known. */
    providerRef: z.string().nullable(),
    /** Set when money was taken for an order that could not take it (ADR 0019). */
    excessReason: z.enum(EXCESS_REASONS).nullable(),
    failureReason: z.string().nullable(),
    createdAt: z.iso.datetime({ offset: true }),
    settledAt: z.iso.datetime({ offset: true }).nullable(),
  })
  .meta({ id: 'AdminPayment' });

export type AdminPayment = z.infer<typeof adminPaymentSchema>;

/** Money going back to the customer (ADR 0022, #255, #257): always the full payment. */
export const adminRefundSchema = z
  .object({
    id: z.uuid(),
    paymentId: z.uuid(),
    reason: z.enum(REFUND_REASONS),
    method: z.enum(REFUND_METHODS),
    status: z.enum(REFUND_STATUSES),
    amount: moneySchema,
    /**
     * The provider's code when it refused. On a `processing` refund, `from_future_income`: LiqPay
     * pays it out of the shop's next payments (#472 T6).
     */
    failureReason: z.string().nullable(),
    /** `POST /admin/orders/{id}/refund/recorded` would take it now. */
    recordable: z.boolean(),
    /** The bank's payment number staff gave for a bank transfer. */
    reference: z.string().nullable(),
    /** The staff member who recorded a bank transfer. */
    recordedBy: z.uuid().nullable(),
    /** Their name, last name first (#420). */
    recordedByName: z.string().nullable(),
    createdAt: z.iso.datetime({ offset: true }),
    updatedAt: z.iso.datetime({ offset: true }),
  })
  .meta({ id: 'AdminRefund' });

export type AdminRefund = z.infer<typeof adminRefundSchema>;

/** A fiscal receipt of the order, issued through Checkbox or by hand (ADR 0021, #261, #433). */
export const adminFiscalReceiptSchema = z
  .object({
    id: z.uuid(),
    kind: z.enum(FISCAL_RECEIPT_KINDS),
    status: z.enum(FISCAL_RECEIPT_STATUSES),
    amount: moneySchema,
    /** Sale receipts: the payment; return receipts: the refund. */
    paymentId: z.uuid().nullable(),
    refundId: z.uuid().nullable(),
    /** The tax service's number and link, once issued. By hand: the number staff typed, no link. */
    fiscalCode: z.string().nullable(),
    taxUrl: z.string().nullable(),
    /** Null for one issued by hand: only `recordedAt` is known. */
    issuedAt: z.iso.datetime({ offset: true }).nullable(),
    /**
     * Why the shop could not issue it: Checkbox's status or error code, `total_mismatch`,
     * `sale_receipt_failed` or `sale_receipt_by_hand`. Kept when it was then issued by hand.
     */
    failureReason: z.string().nullable(),
    /** `POST /admin/orders/{id}/receipt/recorded` would take it now. */
    recordable: z.boolean(),
    /** When staff recorded it as issued by hand (#433 R3); null for one the shop issued. */
    recordedAt: z.iso.datetime({ offset: true }).nullable(),
    recordedBy: z.uuid().nullable(),
    /** Their name, last name first. */
    recordedByName: z.string().nullable(),
    createdAt: z.iso.datetime({ offset: true }),
  })
  .meta({ id: 'AdminFiscalReceipt' });

export type AdminFiscalReceipt = z.infer<typeof adminFiscalReceiptSchema>;

/** An active cash-on-delivery block that applies to the order (#429); lift it by its ID. */
export const adminOrderCodBlockSchema = z
  .object({
    id: z.uuid(),
    /** What is blocked: the order's phone, or an account: the customer's, or the order's email's. */
    target: z.enum(['phone', 'account']),
    reason: z.string(),
    createdAt: z.iso.datetime({ offset: true }),
    /** The staff member who blocked it, last name first. */
    createdByName: z.string().nullable(),
  })
  .meta({ id: 'AdminOrderCodBlock' });

export type AdminOrderCodBlock = z.infer<typeof adminOrderCodBlockSchema>;

/** What a staff member wrote for colleagues about the order (#705); never sent to the customer. */
export const adminStaffNoteSchema = z
  .object({
    id: z.uuid(),
    /** Null once its author deleted it. */
    text: z.string().nullable(),
    authorId: z.uuid(),
    /** The author's name, last name first. */
    authorName: z.string().nullable(),
    createdAt: z.iso.datetime({ offset: true }),
    deletedAt: z.iso.datetime({ offset: true }).nullable(),
  })
  .meta({ id: 'AdminStaffNote' });

export type AdminStaffNote = z.infer<typeof adminStaffNoteSchema>;

export const adminTimelineEntrySchema = z
  .object({
    status: orderStatusSchema,
    at: z.iso.datetime({ offset: true }),
    event: z.string(),
    actorType: orderActorSchema,
    /** The staff member or customer who acted; null for the system. */
    actorId: z.uuid().nullable(),
    /** The staff member's name, last name first; null for a customer or the system (#420). */
    actorName: z.string().nullable(),
    /** Staff's reason, e.g. for a cancel (#247). */
    note: z.string().nullable(),
  })
  .meta({ id: 'AdminOrderTimelineEntry' });

/**
 * What staff can do to an order right now (#415), so the admin shows only the buttons that work:
 * the order's own steps, its waybill, refunds by bank transfer, and receipts issued by hand.
 */
export const ADMIN_ORDER_ACTIONS = [
  'start_fulfilment',
  'change_delivery',
  'cancel',
  'close_parcel',
  'return',
  'late_return',
  'refund_by_transfer',
  'record_refund',
  'record_receipt',
  'create_shipment',
  'delete_shipment',
] as const;

export const adminOrderActionSchema = z.enum(ADMIN_ORDER_ACTIONS).meta({
  id: 'AdminOrderAction',
  description:
    'A staff action on an order: `start_fulfilment`, `change_delivery` (`PATCH /admin/orders/{id}/delivery`), `cancel`, `return`, `late_return`, `refund_by_transfer`, `record_refund` and `record_receipt` (its routes under `/admin/orders/{id}`), `create_shipment` and `delete_shipment` (`/admin/orders/{id}/shipment`), and `close_parcel` (`/admin/orders/{id}/shipment/close`).',
});

export type AdminOrderAction = z.infer<typeof adminOrderActionSchema>;

export const adminOrderSchema = orderSchema
  .omit({ timeline: true })
  .extend({
    locale: localeSchema,
    customer: adminCustomerSchema,
    /** Newest first, deleted ones without their text (#705). */
    staffNotes: z.array(adminStaffNoteSchema),
    payments: z.array(adminPaymentSchema),
    /** Oldest first, failed ones included (#257). */
    refunds: z.array(adminRefundSchema),
    /** The discount code the order used, if any (#293). */
    discountCode: z.string().nullable(),
    /** Cash on delivery is blocked for the order's phone, account or email's account (#299). */
    codBlocked: z.boolean(),
    /** Those blocks, oldest first: at most one for the phone and one for each account (#429). */
    codBlocks: z.array(adminOrderCodBlockSchema),
    /** Fiscal receipts, oldest first (#261). */
    receipts: z.array(adminFiscalReceiptSchema),
    /** The latest waybill (#249); null before one is requested. */
    shipment: adminShipmentSchema.nullable(),
    /**
     * The actions the API would accept for the order as it is now. Each action checks again when
     * it runs, so it can still answer 409 if the order changed meanwhile (#415).
     */
    allowedActions: z.array(adminOrderActionSchema),
    /** Oldest first. */
    timeline: z.array(adminTimelineEntrySchema).min(1),
  })
  .meta({ id: 'AdminOrder' });

export type AdminOrder = z.infer<typeof adminOrderSchema>;

export const MAX_STAFF_NOTE_LENGTH = 1000;

/** `POST /admin/orders/{id}/notes`: a note for colleagues (#705). */
export const addStaffNoteRequestSchema = z
  .strictObject({ text: longTextSchema(MAX_STAFF_NOTE_LENGTH) })
  .meta({ id: 'AddStaffNoteRequest' });

export type AddStaffNoteRequest = z.infer<typeof addStaffNoteRequestSchema>;

export const staffNoteParamsSchema = z.strictObject({
  id: uuidInputSchema,
  noteId: uuidInputSchema,
});

export type StaffNoteParams = z.infer<typeof staffNoteParamsSchema>;

/** `POST /admin/orders/{id}/cancel`: why, shown on the order and kept in the audit log. */
export const cancelOrderRequestSchema = z
  .strictObject({
    reason: lineTextSchema(500).refine((text) => text.length >= 3, 'At least 3 characters.'),
  })
  .meta({ id: 'CancelOrderRequest' });

export type CancelOrderRequest = z.infer<typeof cancelOrderRequestSchema>;

/**
 * `PATCH /admin/orders/{id}/delivery`: who collects the parcel and where, corrected by staff until a
 * waybill exists (#470 S5). Only the fields to change.
 */
export const changeDeliveryRequestSchema = z
  .strictObject({
    /** An active pickup point from `GET /store/delivery/points`; cash on delivery: a branch. */
    pickupPointId: uuidInputSchema.optional(),
    lastName: namePartSchema('Surname.').optional(),
    firstName: namePartSchema('Given name.').optional(),
    paternalName: namePartSchema('Paternal name (по батькові); null removes it.')
      .nullable()
      .optional(),
    /** Any spelling of a Ukrainian mobile number. */
    phone: z.string().trim().min(1).max(40).optional(),
  })
  .refine((body) => Object.keys(body).length > 0, 'Give at least one field to change.')
  .meta({ id: 'ChangeDeliveryRequest' });

export type ChangeDeliveryRequest = z.infer<typeof changeDeliveryRequestSchema>;

/** `POST /admin/orders/{id}/shipment/close`: what happened to the parcel (#433 R2). */
export const closeParcelRequestSchema = z
  .strictObject({
    reason: lineTextSchema(500).refine((text) => text.length >= 3, 'At least 3 characters.'),
  })
  .meta({ id: 'CloseParcelRequest' });

export type CloseParcelRequest = z.infer<typeof closeParcelRequestSchema>;

/** `POST /admin/orders/{id}/return` and `/late-return`: why the customer sent it back (#257, #472). */
export const returnOrderRequestSchema = z
  .strictObject({
    reason: lineTextSchema(500).refine((text) => text.length >= 3, 'At least 3 characters.'),
  })
  .meta({ id: 'ReturnOrderRequest' });

export type ReturnOrderRequest = z.infer<typeof returnOrderRequestSchema>;

/** `POST /admin/orders/{id}/refund/recorded`: a refund sent by bank transfer (#257, #472). */
export const recordRefundRequestSchema = z
  .strictObject({
    /** Which refund: an order can have two waiting, its own and an excess payment's (#484 X4). */
    refundId: z.uuid(),
    /** The bank's payment number, to find the transfer later. */
    reference: lineTextSchema(100).optional(),
  })
  .meta({ id: 'RecordRefundRequest' });

export type RecordRefundRequest = z.infer<typeof recordRefundRequestSchema>;

/** `POST /admin/orders/{id}/receipt/recorded`: a failed receipt that staff issued by hand (#433). */
export const recordReceiptRequestSchema = z
  .strictObject({
    /** Which receipt: a sale's and its return's can both have failed. */
    receiptId: z.uuid(),
    /** The number on the receipt. Its form is the tax service's, so only spaces are refused. */
    fiscalCode: lineTextSchema(64).refine((code) => !/\s/.test(code), 'Must not contain spaces.'),
  })
  .meta({ id: 'RecordReceiptRequest' });

export type RecordReceiptRequest = z.infer<typeof recordReceiptRequestSchema>;
