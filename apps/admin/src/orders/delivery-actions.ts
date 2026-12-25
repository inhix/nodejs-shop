'use server';

import {
  changeDeliveryRequestSchema,
  deliveryCityListSchema,
  pickupPointListSchema,
  storeCitySearchQuerySchema,
  uuidInputSchema,
} from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { refresh } from 'next/cache';
import { z } from 'zod';

import { getApiClient } from '../api-client';
import { refusalFrom } from './api-refusal';
import { deliveryRefusalOf, RECIPIENT_FIELDS } from './delivery-state';
import type { DeliveryState, FoundCity, FoundPoints, RecipientField } from './delivery-state';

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
  const typed: Record<RecipientField, string> = {
    lastName: field(form, 'lastName'),
    firstName: field(form, 'firstName'),
    paternalName: field(form, 'paternalName'),
    phone: field(form, 'phone'),
  };
  const changed = RECIPIENT_FIELDS.filter((name) => typed[name] !== field(form, `${name}Was`));
  const pickupPointId = field(form, 'pickupPointId');
  if (changed.length === 0 && pickupPointId === '') return { result: 'unchanged' };
  const body = changeDeliveryRequestSchema.safeParse({
    ...Object.fromEntries(
      changed.map((name) => [
        name,
        name === 'paternalName' && typed[name] === '' ? null : typed[name],
      ]),
    ),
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

/** Cities one search looks into: the biggest whose name starts with what was typed. */
const CITIES = 5;
const POINTS_PER_CITY = 10;

const searchSchema = z.strictObject({
  city: storeCitySearchQuerySchema.shape.q,
  /** The branch's number, or its street; empty: any. */
  point: z.string().trim().max(100),
  /** Cash on delivery goes to branches only. */
  cod: z.boolean(),
});

/** The pickup points an order can go to, by city. */
export async function findPoints(search: z.input<typeof searchSchema>): Promise<FoundPoints> {
  const asked = searchSchema.safeParse(search);
  if (!asked.success) return [];
  const { city, point, cod } = asked.data;
  const client = await getApiClient();
  const cities = await load(deliveryCityListSchema, () =>
    client.GET('/store/delivery/cities', { params: { query: { q: city, limit: CITIES } } }),
  );
  if (!cities.ok) return null;
  const found: FoundCity[] = [];
  for (const { id, name, region } of cities.data.items) {
    const query = {
      cityId: id,
      limit: POINTS_PER_CITY,
      ...(point !== '' && { q: point }),
      ...(cod && { cod: 'true' as const }),
    };
    const points = await load(pickupPointListSchema, () =>
      client.GET('/store/delivery/points', { params: { query } }),
    );
    if (!points.ok) return null;
    const { items, nextCursor } = points.data;
    if (items.length === 0) continue;
    found.push({
      id,
      name,
      region,
      points: items.map((item) => ({ id: item.id, name: item.name })),
      more: nextCursor !== null,
    });
  }
  return found;
}

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim().slice(0, 100) : '';
}
