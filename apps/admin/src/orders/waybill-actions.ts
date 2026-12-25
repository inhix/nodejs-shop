'use server';

import { adminShipmentSchema, createShipmentRequestSchema, uuidInputSchema } from '@shop/contracts';
import { refresh } from 'next/cache';

import { getApiClient } from '../api-client';
import { refusalFrom } from './api-refusal';
import { parcelNumber } from './parcel-number';
import { HEAVY_KG, isOtherParcel, PARCEL_FIELDS, waybillRefusalOf } from './waybill-state';
import type { ParcelField, WaybillDone, WaybillState } from './waybill-state';

/**
 * Creates or deletes the order's waybill (#436). The page is loaded again after any answer: it
 * shows the waybill as it is now, also one Nova Poshta refused or a colleague made first.
 */
export async function changeWaybill(
  _previous: WaybillState,
  form: FormData,
): Promise<WaybillState> {
  const id = uuidInputSchema.safeParse(form.get('orderId'));
  const action = form.get('action');
  if (!id.success) return { refusal: 'generic' };
  if (action === 'create') return createWaybill(id.data, form);
  // The waybill the page showed: a colleague may have made another since (#477 V1).
  const shipmentId = uuidInputSchema.safeParse(form.get('shipmentId'));
  if (action === 'delete' && shipmentId.success) return deleteWaybill(id.data, shipmentId.data);
  return { refusal: 'generic' };
}

async function createWaybill(id: string, form: FormData): Promise<WaybillState> {
  const typed = {
    weightKg: field(form, 'weightKg'),
    lengthCm: field(form, 'lengthCm'),
    widthCm: field(form, 'widthCm'),
    heightCm: field(form, 'heightCm'),
  };
  const parcel = createShipmentRequestSchema.safeParse({
    weightKg: parcelNumber(typed.weightKg),
    lengthCm: parcelNumber(typed.lengthCm),
    widthCm: parcelNumber(typed.widthCm),
    heightCm: parcelNumber(typed.heightCm),
  });
  if (!parcel.success) {
    const wrong = new Set(parcel.error.issues.map((issue) => issue.path[0]));
    return { invalid: PARCEL_FIELDS.filter((name) => wrong.has(name)), typed };
  }
  // The box is ticked for one weight: another one typed since is asked about again.
  if (parcel.data.weightKg > HEAVY_KG && form.get('heavy') !== typed.weightKg) {
    return { heavy: true, typed };
  }
  const client = await getApiClient();
  let answer: unknown;
  const refusal = await refusalFrom(async () => {
    const sent = await client.POST('/admin/orders/{id}/shipment', {
      params: { path: { id } },
      body: parcel.data,
    });
    answer = sent.data;
    return sent;
  });
  refresh();
  if (refusal !== null) return { refusal: waybillRefusalOf(refusal), typed };
  const shipment = adminShipmentSchema.safeParse(answer);
  if (!shipment.success) return { refusal: 'generic', typed };
  if (isOtherParcel(shipment.data, parcel.data)) return { refusal: 'parcel_ignored', typed };
  return { done: doneAs(shipment.data.status) };
}

async function deleteWaybill(id: string, shipmentId: string): Promise<WaybillState> {
  const client = await getApiClient();
  const refusal = await refusalFrom(() =>
    client.DELETE('/admin/orders/{id}/shipment', {
      params: { path: { id }, query: { shipmentId } },
    }),
  );
  refresh();
  return refusal === null ? { done: 'deleted' } : { refusal: waybillRefusalOf(refusal) };
}

/** `queued` and `creating` both mean the shop finishes it without staff. */
function doneAs(status: string): WaybillDone {
  if (status === 'queued' || status === 'creating') return 'queued';
  return status === 'needs_check' ? 'needs_check' : 'created';
}

function field(form: FormData, name: ParcelField): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim().slice(0, 20) : '';
}
