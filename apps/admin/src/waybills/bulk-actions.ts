'use server';

import {
  bulkShipmentResponseSchema,
  createShipmentRequestSchema,
  MAX_BULK_SHIPMENTS,
  uuidInputSchema,
} from '@shop/contracts';
import type { BulkShipmentRequest } from '@shop/contracts';
import { refresh } from 'next/cache';

import { getApiClient } from '../api-client';
import { refusalFrom } from '../orders/api-refusal';
import { parcelNumber } from '../orders/parcel-number';
import { HEAVY_KG, isOtherParcel, waybillRefusalOf } from '../orders/waybill-state';
import { commonField, numberField, orderField, SIZE_FIELDS } from './bulk-state';
import type { BulkState } from './bulk-state';

/**
 * Asks for waybills for the orders whose weight was filled in (#439). All or nothing until it is
 * sent: one field that makes no sense stops it. The API then takes each order by itself, and the
 * worker creates the waybills. The page is loaded again after any answer.
 */
export async function createWaybills(_previous: BulkState, form: FormData): Promise<BulkState> {
  const ids = orderIds(form);
  const typed = typedIn(form, ids);
  const { shipments, invalid } = readParcels(ids, typed);
  const heavy = shipments
    .filter((parcel) => parcel.weightKg > HEAVY_KG)
    .map((parcel) => orderField('weightKg', parcel.orderId));
  if (invalid.length + heavy.length > 0) {
    return { problem: 'invalid', invalid: [...invalid, ...heavy], heavy, typed };
  }
  if (shipments.length === 0) return { problem: 'empty', typed };

  const client = await getApiClient();
  let answer: unknown;
  const refusal = await refusalFrom(async () => {
    const sent = await client.POST('/admin/shipments/bulk', { body: { shipments } });
    answer = sent.data;
    return sent;
  });
  refresh();
  if (refusal !== null) return { problem: waybillRefusalOf(refusal), typed };
  const parsed = bulkShipmentResponseSchema.safeParse(answer);
  if (!parsed.success) return { problem: 'generic', typed };
  const number = (id: string) => typed[numberField(id)] ?? '';
  const sent = new Map(shipments.map((parcel) => [parcel.orderId, parcel]));
  const reasonOf = ({ orderId, shipment, error }: (typeof parsed.data.results)[number]) => {
    if (error !== null) return waybillRefusalOf(error.code);
    const parcel = sent.get(orderId);
    // Another colleague's waybill was first (#477 V14).
    const other = shipment !== null && parcel !== undefined && isOtherParcel(shipment, parcel);
    return other ? 'parcel_ignored' : undefined;
  };
  const results = parsed.data.results.map((result) => ({
    number: number(result.orderId),
    reason: reasonOf(result),
  }));
  return {
    queued: results.filter(({ reason }) => reason === undefined).map((result) => result.number),
    refused: results.flatMap(({ number, reason }) => (reason ? [{ number, reason }] : [])),
    typed,
  };
}

function orderIds(form: FormData): string[] {
  const ids = form.getAll('order').flatMap((value) => {
    const id = uuidInputSchema.safeParse(value);
    return id.success ? [id.data] : [];
  });
  return [...new Set(ids)].slice(0, MAX_BULK_SHIPMENTS);
}

/** What was typed in the form's own fields; any other name that was sent is left out. */
function typedIn(form: FormData, ids: readonly string[]): Record<string, string> {
  const names = [
    ...SIZE_FIELDS.map(commonField),
    ...ids.flatMap((id) => [
      numberField(id),
      orderField('weightKg', id),
      ...SIZE_FIELDS.map((size) => orderField(size, id)),
    ]),
  ];
  return Object.fromEntries(
    names.flatMap((name) => {
      const value = form.get(name);
      return typeof value === 'string' ? [[name, value.trim().slice(0, 20)]] : [];
    }),
  );
}

/** The parcels to send and the names of the fields that make no sense. */
function readParcels(
  ids: readonly string[],
  typed: Readonly<Record<string, string>>,
): { shipments: BulkShipmentRequest['shipments']; invalid: string[] } {
  const shipments: BulkShipmentRequest['shipments'] = [];
  const invalid = new Set<string>();
  for (const orderId of ids) {
    const weight = orderField('weightKg', orderId);
    /** The field each size comes from: the order's own, else the common one. */
    const source = Object.fromEntries(
      SIZE_FIELDS.map((size) => {
        const own = orderField(size, orderId);
        return [size, (typed[own] ?? '') === '' ? commonField(size) : own];
      }),
    );
    const ownSizes = Object.values(source).some((name) => !name.startsWith('common.'));
    // Not filled in: staff leave this order for later.
    if ((typed[weight] ?? '') === '' && !ownSizes) continue;
    const fields: Record<string, string> = { weightKg: weight, ...source };
    const parcel = createShipmentRequestSchema.safeParse(
      Object.fromEntries(
        Object.entries(fields).map(([name, from]) => [name, parcelNumber(typed[from] ?? '')]),
      ),
    );
    if (parcel.success) shipments.push({ orderId, ...parcel.data });
    else {
      for (const issue of parcel.error.issues) invalid.add(fields[String(issue.path[0])] ?? weight);
    }
  }
  return { shipments, invalid: [...invalid] };
}
