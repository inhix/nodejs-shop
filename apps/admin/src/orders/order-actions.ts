'use server';

import {
  adminOrderSchema,
  cancelOrderRequestSchema,
  closeParcelRequestSchema,
  recordReceiptRequestSchema,
  recordRefundRequestSchema,
  returnOrderRequestSchema,
  uuidInputSchema,
} from '@shop/contracts';
import { refresh } from 'next/cache';
import { z } from 'zod';

import { getApiClient } from '../api-client';
import { refusalFrom } from './api-refusal';
import { keptReason, ORDER_PAGE_ACTIONS, refusalOf } from './order-action-state';
import type { OrderActionState } from './order-action-state';

const actionSchema = z.enum(ORDER_PAGE_ACTIONS);

/**
 * One staff action on an order (#428). The API decides whether it is allowed. The page is loaded
 * again after any answer, also a refusal or none: a colleague may have been faster, or the action
 * may have happened although its answer was lost.
 */
export async function runOrderAction(
  _previous: OrderActionState,
  form: FormData,
): Promise<OrderActionState> {
  const id = uuidInputSchema.safeParse(form.get('orderId'));
  const chosen = actionSchema.safeParse(form.get('action'));
  if (!id.success || !chosen.success) return { result: 'generic' };
  const action = chosen.data;
  const text = form.get('text');
  const typed = typeof text === 'string' ? text.slice(0, 1000) : '';

  // Which transfer or receipt the form is about; the API checks that it belongs to the order.
  const item = { record_refund: 'refundId', record_receipt: 'receiptId' } as const;
  const key = action in item ? item[action as keyof typeof item] : undefined;
  const itemId = key === undefined ? undefined : uuidInputSchema.safeParse(form.get(key)).data;
  if (key !== undefined && itemId === undefined) return { result: 'generic' };
  const about = { action, ...(key !== undefined && { [key]: itemId }) };

  const send = await request(id.data, action, typed.trim(), itemId);
  if (send === null) return { ...about, invalid: true, typed };
  let answer: unknown;
  const refusal = await refusalFrom(async () => {
    const sent = await send();
    answer = sent.data;
    return sent;
  });
  refresh();
  if (refusal !== null) return { ...about, result: refusalOf(refusal), typed };
  const order = adminOrderSchema.safeParse(answer);
  return {
    ...about,
    result: order.success ? keptReason(action, typed.trim(), order.data.timeline) : 'done',
  };
}

type Send = () => Promise<{ data?: unknown; error?: unknown; response: Response }>;

/** The call for an action, or `null` when what was typed does not fit it. */
async function request(
  id: string,
  action: z.infer<typeof actionSchema>,
  typed: string,
  itemId: string | undefined,
): Promise<Send | null> {
  const client = await getApiClient();
  const params = { path: { id } };
  switch (action) {
    case 'start_fulfilment':
      return () => client.POST('/admin/orders/{id}/fulfilment', { params });
    case 'cancel': {
      const body = cancelOrderRequestSchema.safeParse({ reason: typed });
      if (!body.success) return null;
      return () => client.POST('/admin/orders/{id}/cancel', { params, body: body.data });
    }
    case 'close_parcel': {
      const body = closeParcelRequestSchema.safeParse({ reason: typed });
      if (!body.success) return null;
      return () => client.POST('/admin/orders/{id}/shipment/close', { params, body: body.data });
    }
    case 'return': {
      const body = returnOrderRequestSchema.safeParse({ reason: typed });
      if (!body.success) return null;
      return () => client.POST('/admin/orders/{id}/return', { params, body: body.data });
    }
    case 'late_return': {
      const body = returnOrderRequestSchema.safeParse({ reason: typed });
      if (!body.success) return null;
      return () => client.POST('/admin/orders/{id}/late-return', { params, body: body.data });
    }
    case 'refund_by_transfer':
      return () => client.POST('/admin/orders/{id}/refund/bank-transfer', { params });
    case 'record_refund': {
      const body = recordRefundRequestSchema.safeParse({
        refundId: itemId,
        ...(typed !== '' && { reference: typed }),
      });
      if (!body.success) return null;
      return () => client.POST('/admin/orders/{id}/refund/recorded', { params, body: body.data });
    }
    case 'record_receipt': {
      const body = recordReceiptRequestSchema.safeParse({ receiptId: itemId, fiscalCode: typed });
      if (!body.success) return null;
      return () => client.POST('/admin/orders/{id}/receipt/recorded', { params, body: body.data });
    }
  }
}
