'use server';

import { changeDeliveryRequestSchema, uuidInputSchema } from '@shop/contracts';
import { refresh } from 'next/cache';

import { getApiClient } from '../api-client';
import { refusalFrom } from './api-refusal';
import { changedRecipient, deliveryRefusalOf, textOf } from './delivery-state';
import type { DeliveryState } from './delivery-state';

/**
 * Corrects who collects the parcel and where (#470 S5). Only what staff changed is sent, so a page
 * loaded before a colleague's correction does not undo it. The page is loaded again after any answer.
 */
export async function changeDelivery(
  _previous: DeliveryState,
  form: FormData,
): Promise<DeliveryState> {
  const id = uuidInputSchema.safeParse(form.get('orderId'));
  if (!id.success) return { result: 'generic' };
  const typed = changedRecipient(form);
  const pickupPointId = textOf(form, 'pickupPointId');
  if (Object.keys(typed).length === 0 && pickupPointId === '') return { result: 'unchanged' };
  const body = changeDeliveryRequestSchema.safeParse({
    ...typed,
    ...(typed.paternalName === '' && { paternalName: null }),
    ...(pickupPointId !== '' && { pickupPointId }),
  });
  if (!body.success) return { result: 'validation_error', typed };
  const client = await getApiClient();
  const refusal = await refusalFrom(() =>
    client.PATCH('/admin/orders/{id}/delivery', {
      params: { path: { id: id.data } },
      body: body.data,
    }),
  );
  refresh();
  return refusal === null ? { result: 'done' } : { result: deliveryRefusalOf(refusal), typed };
}
