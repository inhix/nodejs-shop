import {
  EXCESS_REASONS,
  PAYMENT_METHODS,
  PAYMENT_PROVIDERS,
  PAYMENT_STATUSES,
  REFUND_METHODS,
  REFUND_REASONS,
  REFUND_STATUSES,
} from '@shop/contracts';
import type { PaymentAction, RefundMethod, RefundReason, RefundStatus } from '@shop/contracts';
import { sql } from 'drizzle-orm';
import {
  check,
  date,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import { currency, id, moneyAmount, oneOf, timestamps } from '../database/columns.js';
import { orders } from '../orders/orders.schema.js';
import { users } from '../users/users.schema.js';

/** Why open attempts were retired; stored as their `failure_reason` (#174, #181). */
export const RETIRE_REASONS = [
  'replaced',
  'order_cancelled',
  'switched_to_cod',
  // The order was paid through another attempt (#198 L2).
  'order_paid',
] as const;

/**
 * Payments (ADR 0019, #169), owned by the payments module. One row per attempt: a card order
 * may have several (a failed one, then another; or one per provider). A COD order has one,
 * created at checkout, that succeeds when Nova Poshta collects the money (Phase 4).
 *
 * An order has at most one counted payment: a succeeded one without an `excess_reason`. A
 * customer who pays at both providers, or after the order was cancelled, must still be recorded;
 * such a payment gets an `excess_reason` and its money goes back (ADR 0019).
 */
export const payments = pgTable(
  'payments',
  {
    id: id(),
    orderId: uuid()
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    method: text({ enum: PAYMENT_METHODS }).notNull(),
    provider: text({ enum: PAYMENT_PROVIDERS }).notNull(),
    /** The provider's ID (monobank `invoiceId`); null for COD and until the provider answers. */
    providerRef: text(),
    status: text({ enum: PAYMENT_STATUSES }).notNull().default('created'),
    amount: moneyAmount(),
    currency: currency(),
    /** Card attempts: hash of the order and the `Idempotency-Key`, so a repeat finds this row. */
    idempotencyKey: text(),
    /** What the customer was given (redirect URL or form), returned again for the same key. */
    paymentAction: jsonb().$type<PaymentAction>(),
    /** Card attempts: when the provider's page stops accepting payment. */
    expiresAt: timestamp({ withTimezone: true }),
    /** The provider's modification time of the last update applied (stale-update check, 3k). */
    providerModifiedAt: timestamp({ withTimezone: true }),
    /** When the money reached our account. */
    settledAt: timestamp({ withTimezone: true }),
    /** Why the attempt failed, e.g. `provider_unavailable`, `replaced`, a provider error code. */
    failureReason: text(),
    /** Set when a succeeded payment's money has to go back (ADR 0019). */
    excessReason: text({ enum: EXCESS_REASONS }),
    ...timestamps(),
  },
  (table) => [
    unique('payments_provider_ref_unique').on(table.provider, table.providerRef),
    unique('payments_idempotency_key_unique').on(table.idempotencyKey),
    index('payments_order_id_idx').on(table.orderId),
    oneOf('payments_method_valid', table.method, PAYMENT_METHODS),
    oneOf('payments_provider_valid', table.provider, PAYMENT_PROVIDERS),
    oneOf('payments_status_valid', table.status, PAYMENT_STATUSES),
    // NULL passes: only a payment to give back has a reason.
    oneOf('payments_excess_reason_valid', table.excessReason, EXCESS_REASONS),
    // COD money is collected by Nova Poshta; card money by a card provider (docs/architecture.md).
    check(
      'payments_method_provider',
      sql`(${table.method} = 'cod') = (${table.provider} = 'nova_poshta')`,
    ),
    // Only a succeeded payment can be one to give back.
    check(
      'payments_excess_only_succeeded',
      sql`${table.excessReason} IS NULL OR ${table.status} = 'succeeded'`,
    ),
    check('payments_currency_uah', sql`${table.currency} = 'UAH'`),
    check('payments_amount_positive', sql`${table.amount} > 0`),
    // The shapes the code relies on, so a future bug is a clear constraint error, not a 500
    // further on (#185 J16): a card attempt has its key and deadline, a COD row neither.
    check(
      'payments_card_shape',
      sql`(${table.method} = 'card' AND ${table.idempotencyKey} IS NOT NULL AND ${table.expiresAt} IS NOT NULL) OR (${table.method} = 'cod' AND ${table.idempotencyKey} IS NULL AND ${table.expiresAt} IS NULL)`,
    ),
    // A payment page was handed out only for an invoice the provider created.
    check(
      'payments_action_has_ref',
      sql`${table.paymentAction} IS NULL OR ${table.providerRef} IS NOT NULL`,
    ),
    check(
      'payments_action_object',
      sql`${table.paymentAction} IS NULL OR jsonb_typeof(${table.paymentAction}) = 'object'`,
    ),
    // When the money reached us: a succeeded payment's only (#185 J5).
    check(
      'payments_settled_only_succeeded',
      sql`${table.settledAt} IS NULL OR ${table.status} = 'succeeded'`,
    ),
    // One cash-on-delivery payment per order (checkout and switch-to-COD create it).
    uniqueIndex('payments_one_cod_per_order')
      .on(table.orderId)
      .where(sql`${table.method} = 'cod'`),
    // One payment counted towards an order: any other succeeded one is excess, to give back.
    uniqueIndex('payments_one_counted_per_order')
      .on(table.orderId)
      .where(sql`${table.status} = 'succeeded' AND ${table.excessReason} IS NULL`),
    // Reconciliation pages through open card attempts by ID (#181 G5). Card only: COD rows stay
    // `created` for their whole life in Phase 3 and would fill it (#185, J6).
    index('payments_open_idx')
      .on(table.id)
      .where(sql`${table.method} = 'card' AND ${table.status} IN ('created', 'processing')`),
    // The refund catch-up looks for excess payments not given back (#424): very few rows.
    index('payments_excess_idx')
      .on(table.id)
      .where(sql`${table.excessReason} IS NOT NULL`),
    // Reconciliation also asks about failed attempts, retired or declined, until shortly after
    // their page closed (#181 G2, #198 L4): a range on `expires_at`, so old rows cost nothing.
    index('payments_closed_idx')
      .on(table.expiresAt, table.id)
      .where(
        sql`${table.method} = 'card' AND ${table.status} = 'failed' AND ${table.providerRef} IS NOT NULL`,
      ),
  ],
);

export const PAYMENT_EVENT_OUTCOMES = ['applied', 'stale', 'ignored'] as const;

/**
 * Every update a provider sent us (ADR 0019, #171), whether it changed anything or not: the
 * record of what we were told about money, kept forever. `(provider, dedup_key)` is unique, so
 * a repeated webhook fails to insert and is skipped. The payload is the verified body with card
 * and wallet details removed.
 */
export const paymentEvents = pgTable(
  'payment_events',
  {
    id: id(),
    provider: text({ enum: PAYMENT_PROVIDERS }).notNull(),
    /** monobank: `invoiceId:status:modifiedDate` (it sends no event ID). */
    dedupKey: text().notNull(),
    /** Null when the update is for an invoice we do not know. */
    paymentId: uuid().references(() => payments.id, { onDelete: 'restrict' }),
    outcome: text({ enum: PAYMENT_EVENT_OUTCOMES }).notNull(),
    payload: jsonb().$type<Readonly<Record<string, unknown>>>().notNull(),
    ...timestamps(),
  },
  (table) => [
    unique('payment_events_provider_dedup_key_unique').on(table.provider, table.dedupKey),
    index('payment_events_payment_id_idx').on(table.paymentId),
    oneOf('payment_events_provider_valid', table.provider, PAYMENT_PROVIDERS),
    oneOf('payment_events_outcome_valid', table.outcome, PAYMENT_EVENT_OUTCOMES),
    check('payment_events_payload_object', sql`jsonb_typeof(${table.payload}) = 'object'`),
    // An update that changed a payment, or lost to a newer one, names that payment (#185 J16).
    check(
      'payment_events_outcome_has_payment',
      sql`${table.outcome} = 'ignored' OR ${table.paymentId} IS NOT NULL`,
    ),
  ],
);

/**
 * Money going back to a customer (ADR 0022, #255): always the full payment. A card refund goes
 * through the provider and is confirmed by its `reversed` update (webhook or reconciliation); a
 * COD refund is a bank transfer staff record. One live refund per payment; failed ones stay as
 * records.
 */
export const refunds = pgTable(
  'refunds',
  {
    /** Also monobank's `extRef` for the cancellation. */
    id: id(),
    paymentId: uuid()
      .notNull()
      .references(() => payments.id, { onDelete: 'restrict' }),
    // Orders are never deleted.
    orderId: uuid()
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    reason: text().$type<RefundReason>().notNull(),
    method: text().$type<RefundMethod>().notNull(),
    status: text().$type<RefundStatus>().notNull().default('pending'),
    amount: moneyAmount(),
    currency: currency(),
    /** The provider's time on its latest answer about this refund. */
    providerModifiedAt: timestamp({ withTimezone: true }),
    /** The provider's error code when it refused. */
    failureReason: text(),
    /**
     * When we last went to the provider about this refund: a run's claim while a pending one is
     * sent (it blocks other runs), then reconciliation's checks of a processing one.
     */
    lastCheckedAt: timestamp({ withTimezone: true }),
    /** The bank's payment number staff gave for a bank transfer (#257). */
    reference: text(),
    /** Staff who recorded a bank transfer (COD, #257). */
    recordedBy: uuid().references(() => users.id, { onDelete: 'restrict' }),
    ...timestamps(),
  },
  (table) => [
    // One live refund per payment: never two for the same money.
    uniqueIndex('refunds_one_live_per_payment')
      .on(table.paymentId)
      .where(sql`${table.status} <> 'failed'`),
    index('refunds_payment_id_idx').on(table.paymentId),
    index('refunds_order_id_idx').on(table.orderId),
    index('refunds_recorded_by_idx').on(table.recordedBy),
    // Reconciliation: processing refunds, the longest unchecked first.
    index('refunds_processing_idx')
      .on(table.lastCheckedAt)
      .where(sql`${table.status} = 'processing'`),
    // Staff's overview and order filter (#493): refused refunds, and transfers still to be sent.
    index('refunds_failed_idx')
      .on(table.paymentId)
      .where(sql`${table.status} = 'failed'`),
    index('refunds_transfer_due_idx')
      .on(table.orderId)
      .where(sql`${table.method} = 'bank_transfer' AND ${table.status} = 'pending'`),
    oneOf('refunds_reason_valid', table.reason, REFUND_REASONS),
    oneOf('refunds_method_valid', table.method, REFUND_METHODS),
    oneOf('refunds_status_valid', table.status, REFUND_STATUSES),
    check('refunds_amount_positive', sql`${table.amount} > 0`),
    check('refunds_currency_uah', sql`${table.currency} = 'UAH'`),
    check(
      'refunds_reference_bank_transfer',
      sql`${table.reference} IS NULL OR ${table.method} = 'bank_transfer'`,
    ),
    check(
      'refunds_recorded_by_bank_transfer',
      sql`${table.recordedBy} IS NULL OR ${table.method} = 'bank_transfer'`,
    ),
  ],
);

/**
 * The Kyiv days the payout check has finished (#581), so a run can make up for days without one
 * (a worker or Redis that was down). Written with that day's alerts.
 */
export const payoutChecks = pgTable(
  'payout_checks',
  { id: id(), day: date({ mode: 'string' }).notNull(), ...timestamps() },
  (table) => [uniqueIndex('payout_checks_day_unique').on(table.day)],
);
