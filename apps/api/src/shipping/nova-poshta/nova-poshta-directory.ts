import type { PickupPointKind } from '@shop/contracts';
import { z } from 'zod';

import type { DirectoryCity, DirectoryPoint } from '../shipping-provider.js';

/**
 * Reading Nova Poshta's directory rows (docs/vendor/nova-poshta/api.md, "Directory") and the
 * rule for which points customers can pick (ADR 0020). Pure functions: the client fetches, the
 * sync stores.
 */

/** `getWarehouseTypes` refs the shop offers, and the kind each becomes (ADR 0020). */
export const OFFERED_TYPES: ReadonlyMap<string, PickupPointKind> = new Map([
  ['841339c7-591a-42e2-8233-7a0a00f0ed6f', 'branch'], // Поштове(ий)
  ['9a68df70-0267-42a8-bb5c-37f427e36ee4', 'branch'], // Вантажне(ий)
  ['6f8c7162-4b72-4b0a-88e5-906948c6a92f', 'branch'], // Поштове відділення з обмеження (Parcel Shop)
  ['f9316480-5f2d-425d-bc2c-ac7cd29decf0', 'locker'], // Поштомат
]);

/** Lockers that serve one building's residents only: a general customer cannot use them. */
const RESIDENTS_ONLY = 'ForResidentsOfEntrance';

const WORKING = 'Working';

/** The fields of an `Address.getCities` row we use. Nova Poshta sends everything as strings. */
export const novaPoshtaCitySchema = z.object({
  Ref: z.string().min(1),
  Description: z.string().trim().min(1),
  AreaDescription: z.string(),
});

const optionalNumber = z.union([z.string(), z.number()]).optional();

/** The fields of an `Address.getWarehouses` row we use. */
export const novaPoshtaPointSchema = z.object({
  Ref: z.string().min(1),
  CityRef: z.string().min(1),
  Number: z.union([z.string(), z.number()]).transform(String),
  Description: z.string().trim().min(1),
  ShortAddress: z.string().trim(),
  TypeOfWarehouse: z.string(),
  CategoryOfWarehouse: z.string(),
  WarehouseStatus: z.string(),
  DenyToSelect: z.union([z.string(), z.number()]).optional(),
  PostMachineType: z.string().optional(),
  PostalCodeUA: z.string().optional(),
  Latitude: optionalNumber,
  Longitude: optionalNumber,
  PlaceMaxWeightAllowed: optionalNumber,
  TotalMaxWeightAllowed: optionalNumber,
  Schedule: z.record(z.string(), z.string()).optional(),
});

export type NovaPoshtaCity = z.infer<typeof novaPoshtaCitySchema>;
export type NovaPoshtaPoint = z.infer<typeof novaPoshtaPointSchema>;

export function toDirectoryCity(row: NovaPoshtaCity): DirectoryCity {
  return { providerRef: row.Ref, name: row.Description, region: row.AreaDescription.trim() };
}

export function toDirectoryPoint(row: NovaPoshtaPoint): DirectoryPoint {
  const kind = OFFERED_TYPES.get(row.TypeOfWarehouse) ?? null;
  return {
    providerRef: row.Ref,
    cityRef: row.CityRef,
    kind,
    offered: kind !== null && isOpenToEveryone(row),
    number: row.Number,
    name: row.Description,
    // A few points have no short address; the description still names the place.
    shortAddress: row.ShortAddress === '' ? row.Description : row.ShortAddress,
    postalCode: blankToNull(row.PostalCodeUA),
    latitude: coordinate(row.Latitude),
    longitude: coordinate(row.Longitude),
    maxWeightKg: maxWeight(row),
    schedule: row.Schedule ?? null,
    providerType: row.TypeOfWarehouse,
    providerCategory: row.CategoryOfWarehouse,
    providerStatus: row.WarehouseStatus,
  };
}

/** Working, selectable, and not reserved for one building (ADR 0020). */
function isOpenToEveryone(row: NovaPoshtaPoint): boolean {
  return (
    row.WarehouseStatus === WORKING &&
    String(row.DenyToSelect ?? '0') !== '1' &&
    row.PostMachineType !== RESIDENTS_ONLY
  );
}

/** Lockers give a total limit, branches a per-place one; `0` means none given. */
function maxWeight(row: NovaPoshtaPoint): number | null {
  const total = positiveInteger(row.TotalMaxWeightAllowed);
  return total ?? positiveInteger(row.PlaceMaxWeightAllowed);
}

function positiveInteger(value: string | number | undefined): number | null {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

function coordinate(value: string | number | undefined): number | null {
  if (value === undefined || value === '') return null;
  const number = Number(value);
  // 0,0 is in the Atlantic: Nova Poshta's way of saying "unknown".
  return Number.isFinite(number) && number !== 0 ? number : null;
}

function blankToNull(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? '';
  return trimmed === '' ? null : trimmed;
}
