import type { AttentionKind } from '@shop/contracts';

/**
 * Something that waits for a person (#477 V3), as the module that owns the data reports it.
 * Checkout puts them in one list.
 */
export interface Attention {
  /** Its payment, refund, receipt or shipment. */
  readonly id: string;
  readonly kind: AttentionKind;
  readonly orderId: string;
  /** Never moves while it waits, so the list's pages stay in order. */
  readonly since: Date;
  /** Kopiykas; null for a waybill. */
  readonly amount: number | null;
}
