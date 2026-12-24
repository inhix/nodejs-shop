'use server';

import {
  cancelOrderRequestSchema,
  recordRefundRequestSchema,
  returnOrderRequestSchema,
  uuidInputSchema,
} from '@shop/contracts';
import { toApiError } from '@shop/next-session/api-error';
import { refresh } from 'next/cache';
import { z } from 'zod';

import { getApiClient } from '../api-client';
import { ORDER_PAGE_ACTIONS, refusalOf } from './order-action-state';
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

  const send = await request(id.data, action, typed.trim());
  if (send === null) return { action, invalid: true, typed };
  const refusal = await refusalFrom(send);
  refresh();
  return refusal === null
    ? { action, result: 'done' }
    : { action, result: refusalOf(refusal), typed };
}

type Send = () => Promise<{ error?: unknown; response: Response }>;

/** The call for an action, or `null` when what was typed does not fit it. */
async function request(
  id: string,
  action: z.infer<typeof actionSchema>,
  typed: string,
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
    case 'return': {
      const body = returnOrderRequestSchema.safeParse({ reason: typed });
      if (!body.success) return null;
      return () => client.POST('/admin/orders/{id}/return', { params, body: body.data });
    }
    case 'record_refund': {
      const body = recordRefundRequestSchema.safeParse(typed === '' ? {} : { reference: typed });
      if (!body.success) return null;
      return () => client.POST('/admin/orders/{id}/refund/recorded', { params, body: body.data });
    }
  }
}

/** The API's code when it refused or did not answer; `null` when it did as asked. */
async function refusalFrom(send: Send): Promise<string | null> {
  try {
    const { error, response } = await send();
    return response.ok ? null : toApiError(error, response).code;
  } catch (thrown) {
    return toApiError(thrown).code;
  }
}
