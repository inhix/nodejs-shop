import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { novaPoshtaPointSchema, toDirectoryPoint } from './nova-poshta-directory.js';
import type { NovaPoshtaPoint } from './nova-poshta-directory.js';

/** Real rows from the API (read-only probe, 2026-12-15): a branch, two lockers, a Parcel Shop. */
const rows = (
  JSON.parse(
    readFileSync(
      new URL('../../../test/fixtures/nova-poshta/warehouses-page.json', import.meta.url),
      'utf8',
    ),
  ) as { data: unknown[] }
).data.map((row) => novaPoshtaPointSchema.parse(row));

function row(find: (point: NovaPoshtaPoint) => boolean): NovaPoshtaPoint {
  const found = rows.find(find);
  if (found === undefined) throw new Error('fixture row missing');
  return found;
}

const BRANCH = row((point) => point.CategoryOfWarehouse === 'Branch');
const LOCKER = row((point) => point.PostMachineType === 'FullDayService');
const RESIDENTS_LOCKER = row((point) => point.PostMachineType === 'ForResidentsOfEntrance');
const PARCEL_SHOP = row((point) => point.CategoryOfWarehouse === 'Store');
const PRIVATBANK_LOCKER = '95dc212d-479c-4ffb-a8ab-8c1b9073d0bc';

describe('which Nova Poshta points customers can pick (ADR 0020)', () => {
  it('offers working branches, Parcel Shops and Nova Poshta lockers', () => {
    expect(toDirectoryPoint(BRANCH)).toMatchObject({ kind: 'branch', offered: true });
    expect(toDirectoryPoint(PARCEL_SHOP)).toMatchObject({ kind: 'branch', offered: true });
    expect(toDirectoryPoint(LOCKER)).toMatchObject({ kind: 'locker', offered: true });
  });

  it('keeps lockers for one building as lockers, but does not offer them', () => {
    expect(toDirectoryPoint(RESIDENTS_LOCKER)).toMatchObject({ kind: 'locker', offered: false });
  });

  it('gives a type the shop does not offer no kind', () => {
    const point = toDirectoryPoint({ ...LOCKER, TypeOfWarehouse: PRIVATBANK_LOCKER });
    expect(point).toMatchObject({ kind: null, offered: false, providerType: PRIVATBANK_LOCKER });
  });

  it.each([
    ['a point that is not working', { WarehouseStatus: 'Closed' }],
    ['a point Nova Poshta marks not selectable', { DenyToSelect: '1' }],
    ['a point Nova Poshta marks not selectable (number)', { DenyToSelect: 1 }],
  ])('does not offer %s', (_case, change) => {
    expect(toDirectoryPoint({ ...BRANCH, ...change })).toMatchObject({
      kind: 'branch',
      offered: false,
    });
  });

  it('keeps the raw type, category and status for audits', () => {
    expect(toDirectoryPoint(BRANCH)).toMatchObject({
      providerType: BRANCH.TypeOfWarehouse,
      providerCategory: 'Branch',
      providerStatus: 'Working',
    });
  });
});

describe('reading a Nova Poshta point', () => {
  it('reads the number, names, city and opening hours', () => {
    const point = toDirectoryPoint(BRANCH);
    expect(point).toMatchObject({
      providerRef: BRANCH.Ref,
      cityRef: BRANCH.CityRef,
      number: BRANCH.Number,
      name: BRANCH.Description,
      shortAddress: BRANCH.ShortAddress,
    });
    expect(point.schedule).toEqual(BRANCH.Schedule);
  });

  it('takes a locker’s total weight limit and a branch’s per-place one', () => {
    expect(toDirectoryPoint(LOCKER).maxWeightKg).toBe(Number(LOCKER.TotalMaxWeightAllowed));
    expect(toDirectoryPoint(BRANCH).maxWeightKg).toBe(Number(BRANCH.PlaceMaxWeightAllowed));
    expect(
      toDirectoryPoint({ ...BRANCH, TotalMaxWeightAllowed: '0', PlaceMaxWeightAllowed: '0' })
        .maxWeightKg,
    ).toBeNull();
  });

  it('reads coordinates, treating 0 and blanks as unknown', () => {
    expect(toDirectoryPoint(BRANCH).latitude).toBeCloseTo(Number(BRANCH.Latitude));
    expect(toDirectoryPoint({ ...BRANCH, Latitude: '0.000000000000000' }).latitude).toBeNull();
    expect(toDirectoryPoint({ ...BRANCH, Longitude: '' }).longitude).toBeNull();
  });

  it('falls back to the description when the short address is blank', () => {
    expect(toDirectoryPoint({ ...BRANCH, ShortAddress: '' }).shortAddress).toBe(BRANCH.Description);
  });

  it('reads a numeric point number as text', () => {
    const parsed = novaPoshtaPointSchema.parse({ ...BRANCH, Number: 7 });
    expect(toDirectoryPoint(parsed).number).toBe('7');
  });

  it('refuses a row without the fields the shop needs', () => {
    expect(novaPoshtaPointSchema.safeParse({ ...BRANCH, Ref: '' }).success).toBe(false);
    expect(novaPoshtaPointSchema.safeParse({ ...BRANCH, Description: ' ' }).success).toBe(false);
  });
});
