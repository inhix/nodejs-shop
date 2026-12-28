import type { AdminVariant } from '@shop/contracts';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import messages from '../../messages/uk.json';
import { StockForm } from './stock-form';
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
const stock = (available: number) => ({ onHand: available, reserved: 0, available, version: 1 });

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
  waiting: 0,
  sale: null,
  version: 1,
  createdAt: AT,
  updatedAt: AT,
};

function render(element: ReactElement): string {
  const props = { locale: 'uk' as const, messages, children: element };
  return renderToStaticMarkup(createElement(NextIntlClientProvider, props));
}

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
    sale: null,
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

it('the form shows a sale that is on or planned, not one that is over', () => {
  const sale = {
    price: uah(2_000),
    pricePerMetre: uah(20_000),
    startsOn: '2027-01-08',
    endsOn: '2027-01-15',
  };
  const fields = (state: 'planned' | 'active' | 'ended') => {
    const { salePrice, saleStartsOn, saleEndsOn } = variantFieldsOf({
      ...VARIANT,
      sale: { ...sale, state },
    });
    return [salePrice, saleStartsOn, saleEndsOn];
  };
  expect(fields('planned')).toEqual(['200,00', '2027-01-08', '2027-01-15']);
  expect(fields('active')).toEqual(fields('planned'));
  expect(fields('ended')).toEqual(['', '', '']);
});

it.each([
  [
    'length',
    { onHand: 453, reserved: 25, available: 428, version: 7 },
    ['45,3 м', '2,5 м', '42,8 м'],
  ],
  ['piece', { onHand: 10, reserved: 2, available: 8, version: 7 }, ['10 шт.', '2 шт.', '8 шт.']],
] as const)('the stock form of a %s shows and sends the stock it is based on', (...row) => {
  const [measure, shown, amounts] = row;
  const html = render(
    createElement(StockForm, { variant: { ...VARIANT, measure, stock: shown } }),
  ).replaceAll(/[\u00a0\u202f]/g, ' ');
  const texts = [...html.matchAll(/<d[dt][^>]*>([^<]*)</g)].map(([, text]) => text);
  expect(texts).toEqual([
    'Усього на складі зараз',
    amounts[0],
    'З них для відкритих замовлень',
    amounts[1],
    'Вільно для продажу',
    amounts[2],
  ]);
  expect(html).toContain(messages.StockForm.howTo[measure]);
  // The stock's version, not the variant's.
  expect(html).toContain('name="version" value="7"');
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

  const sale = { salePrice: '200', saleStartsOn: '2027-01-08', saleEndsOn: '2027-01-15' };

  it('sends a sale, and none while its fields are empty (#752)', async () => {
    answers(200, VARIANT);
    await saveVariant({}, formOf({ ...changing, ...sale }));
    await expect(request().json()).resolves.toMatchObject({
      sale: { price: uah(20_000), startsOn: '2027-01-08', endsOn: '2027-01-15' },
    });
    await saveVariant({}, formOf(changing));
    await expect(request().json()).resolves.toMatchObject({ sale: null });
  });

  it.each([
    [{ salePrice: '' }, { salePrice: 'price_format' }],
    [{ salePrice: '200,05' }, { salePrice: 'price_step' }],
    [{ saleStartsOn: '' }, { saleStartsOn: 'day_required' }],
    [{ saleEndsOn: '' }, { saleEndsOn: 'day_required' }],
    [{ saleEndsOn: '2027-01-07' }, { saleEndsOn: 'ends_before' }],
  ])('names the wrong field of a sale: %o', async (wrong, errors) => {
    const state = await saveVariant({}, formOf({ ...changing, ...sale, ...wrong }));
    expect(state.errors).toEqual(errors);
    expect(sent).not.toHaveBeenCalled();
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
    ['changing', changing],
    ['adding', adding],
  ])('%s: a smallest cut off the step is named at its field (#425 N9)', async (_name, form) => {
    const cut = { minQuantity: '0,5', quantityStep: '0,3' };
    const off = await saveVariant({}, formOf({ ...form, ...cut }));
    expect(off.errors).toEqual({ minQuantity: 'min_off_step' });
    expect(messages.VariantForm.errors.min_off_step).toContain('крок');
    // Not metres at all, or over 100 m, stays that problem.
    const long = await saveVariant({}, formOf({ ...form, ...cut, minQuantity: '150' }));
    expect(long.errors).toEqual({ minQuantity: 'length_format' });
    expect(sent).not.toHaveBeenCalled();

    answers(200, VARIANT);
    await expect(saveVariant({}, formOf({ ...form, ...cut, minQuantity: '0,6' }))).resolves.toEqual(
      { saved: true },
    );
  });

  it.each([
    [409, 'sku_taken', { errors: { sku: 'sku_taken' } }],
    [409, 'sale_not_lower', { errors: { salePrice: 'sale_not_lower' } }],
    [409, 'sale_over', { errors: { saleEndsOn: 'sale_over' } }],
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
    version: '7',
    available: '45,3',
    reason: 'count',
  };

  it('sends the count in 10 cm steps, with the version of the stock the page showed', async () => {
    answers(200, { variantId: id(5), onHand: 473, reserved: 20, available: 453, version: 8 });
    await expect(setStock({}, formOf(counting))).resolves.toEqual({ saved: true });
    await expect(request().json()).resolves.toEqual({
      available: 453,
      version: 7,
      reason: 'count',
    });
  });

  it('refuses a stock without a number or a reason', async () => {
    const empty = { ...counting, available: '', reason: '' };
    await expect(setStock({}, formOf(empty))).resolves.toMatchObject({
      errors: { available: 'length_format', reason: 'reason_required' },
    });
    await expect(setStock({}, formOf({ ...empty, measure: 'piece' }))).resolves.toMatchObject({
      errors: { available: 'pieces_format' },
    });
    expect(sent).not.toHaveBeenCalled();
  });

  it('a stock that changed meanwhile keeps what was typed', async () => {
    refuses(409, 'stock_changed');
    const kept = { available: '45,3', reason: 'count' };
    await expect(setStock({}, formOf(counting))).resolves.toEqual({
      problem: 'stock_changed',
      typed: kept,
    });
  });
});
