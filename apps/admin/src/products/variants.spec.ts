import type { AdminVariant } from '@shop/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { deleteVariant, saveVariant, setStock } from './variant-actions';
import {
  otherOptionsIn,
  quantityOf,
  quantityText,
  variantFieldsOf,
  variantInput,
} from './variant-input';

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/cache', () => ({ refresh }));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined }),
}));

const id = (n: number) => `01937a5e-0000-7000-8000-00000000000${String(n)}`;
const AT = '2026-12-24T10:00:00.000Z';
const uah = (amount: number) => ({ amount, currency: 'UAH' });
const stock = (available: number) => ({ onHand: available, reserved: 0, available });

const VARIANT: AdminVariant = {
  id: id(5),
  productId: id(1),
  sku: 'LEN-1',
  price: uah(2505),
  measure: 'length',
  minQuantity: 5,
  quantityStep: 1,
  pricePerMetre: uah(25_050),
  attributes: {},
  colorFamilies: [],
  swatchHex: null,
  stock: stock(0),
  version: 1,
  createdAt: AT,
  updatedAt: AT,
};

it('quantityOf: metres down to 10 cm, whole pieces, nothing else', () => {
  const metres = ['45,3', '45.30', '45', '1 000', '0', '45,35', '-1', '1e3', ''];
  expect(metres.map((typed) => quantityOf('length', typed))).toEqual([
    453,
    453,
    450,
    10_000,
    0,
    null,
    null,
    null,
    null,
  ]);
  expect(['12', '0', '1,5', ''].map((typed) => quantityOf('piece', typed))).toEqual([
    12,
    0,
    null,
    null,
  ]);
  expect([quantityText('length', 453), quantityText('piece', 12)]).toEqual(['45,3', '12']);
});

it('a saved variant goes back as it was, with its older options', () => {
  const variant: AdminVariant = {
    ...VARIANT,
    attributes: { waist: '30', color: 'синій' },
    colorFamilies: ['blue', 'white'],
    swatchHex: '#1f3a5f',
  };
  expect(variantInput('length', variantFieldsOf(variant))).toEqual({
    sku: 'LEN-1',
    attributes: { color: 'синій', waist: '30' },
    colorFamilies: ['blue', 'white'],
    swatchHex: '#1f3a5f',
    pricePerMetre: uah(25_050),
    minQuantity: 5,
    quantityStep: 1,
  });
  expect(otherOptionsIn('{broken')).toEqual([]);
  expect(otherOptionsIn('{"a":1}')).toEqual([]);
});

describe('the actions', () => {
  const sent = vi.fn<(request: Request) => Promise<Response>>();
  const answers = (status: number, body: unknown) => {
    const headers = {
      'content-type': status < 400 ? 'application/json' : 'application/problem+json',
    };
    sent.mockResolvedValue(new Response(JSON.stringify(body), { status, headers }));
  };
  const refuses = (status: number, code: string) => {
    answers(status, { type: 'about:blank', title: 'No', status, code, instance: '/x' });
  };
  const formOf = (fields: Record<string, string>) => {
    const form = new FormData();
    for (const [name, value] of Object.entries(fields)) form.set(name, value);
    return form;
  };
  const request = () => {
    const [last] = sent.mock.lastCall ?? [];
    if (last === undefined) throw new Error('Nothing was sent');
    return last;
  };

  beforeEach(() => {
    vi.stubEnv('API_URL', 'http://api.test');
    vi.stubGlobal('fetch', sent);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  const typed = { ...variantFieldsOf(VARIANT), color: 'синій' };
  const adding = { productId: id(1), measure: 'length', ...typed };
  const changing = { id: id(5), version: '4', measure: 'length', ...typed };

  it('adds a variant to its product', async () => {
    answers(201, VARIANT);
    await expect(saveVariant({}, formOf(adding))).resolves.toEqual({ saved: true });
    expect(request().url).toBe(`http://api.test/admin/products/${id(1)}/variants`);
    await expect(request().json()).resolves.toMatchObject({
      measure: 'length',
      attributes: { color: 'синій' },
      pricePerMetre: uah(25_050),
    });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('changes a variant on the version the page showed', async () => {
    answers(200, VARIANT);
    await expect(saveVariant({}, formOf(changing))).resolves.toEqual({ saved: true });
    expect([request().method, request().url]).toEqual([
      'PATCH',
      `http://api.test/admin/variants/${id(5)}`,
    ]);
    const body: unknown = await request().json();
    expect(body).toMatchObject({ version: 4 });
    expect(body).not.toHaveProperty('measure');
  });

  it('says at each field what is wrong, and sends nothing', async () => {
    const wrong = {
      ...changing,
      sku: '',
      price: '25,05',
      secondFamily: 'blue',
      family: 'blue',
      swatchHex: 'blue',
      minQuantity: '0,55',
      quantityStep: '0',
    };
    const { errors } = await saveVariant({}, formOf(wrong));
    expect(errors).toEqual({
      sku: 'sku_required',
      price: 'price_step',
      secondFamily: 'family_twice',
      swatchHex: 'swatch_format',
      minQuantity: 'length_format',
      quantityStep: 'length_format',
    });
    expect(sent).not.toHaveBeenCalled();
  });

  it.each([
    [409, 'sku_taken', { errors: { sku: 'sku_taken' } }],
    [409, 'duplicate_variant', { errors: { color: 'duplicate_variant' } }],
    [409, 'stale_version', { problem: 'stale_version' }],
    [409, 'measure_mismatch', { problem: 'generic' }],
  ])('a save refused with %i %s keeps what was typed', async (status, code, expected) => {
    refuses(status, code);
    await expect(saveVariant({}, formOf(changing))).resolves.toEqual({ ...expected, typed });
  });

  it('deletes a variant, but not the last one', async () => {
    const form = formOf({ id: id(5), version: '4' });
    sent.mockResolvedValue(new Response(null, { status: 204 }));
    await expect(deleteVariant({}, form)).resolves.toEqual({});
    expect(request().url).toBe(`http://api.test/admin/variants/${id(5)}?version=4`);
    refuses(409, 'last_variant');
    await expect(deleteVariant({}, form)).resolves.toEqual({ problem: 'last_variant' });
  });

  const counting = {
    id: id(5),
    measure: 'length',
    expectedOnHand: '500',
    onHand: '45,3',
    reason: 'count',
  };

  it('sets the stock in 10 cm steps, on the count the page showed', async () => {
    answers(200, { variantId: id(5), ...stock(453) });
    await expect(setStock({}, formOf(counting))).resolves.toEqual({ saved: true });
    await expect(request().json()).resolves.toEqual({
      onHand: 453,
      expectedOnHand: 500,
      reason: 'count',
    });
  });

  it('refuses a stock without a number or a reason', async () => {
    const empty = { ...counting, onHand: '', reason: '' };
    await expect(setStock({}, formOf(empty))).resolves.toMatchObject({
      errors: { onHand: 'length_format', reason: 'reason_required' },
    });
    await expect(setStock({}, formOf({ ...empty, measure: 'piece' }))).resolves.toMatchObject({
      errors: { onHand: 'pieces_format' },
    });
    expect(sent).not.toHaveBeenCalled();
  });

  it.each([
    ['stock_changed', { problem: 'stock_changed' }],
    ['below_reserved', { errors: { onHand: 'below_reserved' } }],
  ])('a stock refused with %s keeps what was typed', async (code, expected) => {
    refuses(409, code);
    const kept = { onHand: '45,3', reason: 'count' };
    await expect(setStock({}, formOf(counting))).resolves.toEqual({ ...expected, typed: kept });
  });
});
