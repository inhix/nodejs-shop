import type { BulkProductPreviewItem } from '@shop/contracts';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import messages from '../../messages/uk.json';
import { previewBulk, saveBulk } from './bulk-actions';
import { changeIn, editsOf, priceLines, requestsOf, undoOf } from './bulk-edit';
import { BulkPreview } from './bulk-preview';
import { BulkResult } from './bulk-result';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/cache', () => ({ refresh }));
const post = vi.hoisted(() => vi.fn());
vi.mock('../api-client', () => ({ getApiClient: () => Promise.resolve({ POST: post }) }));

const ID = '01937a5e-0000-7000-8000-000000000001';
const OTHER = '01937a5e-0000-7000-8000-000000000002';
const CATEGORY = '01937a5e-0000-7000-8000-00000000000c';
const uah = (amount: number) => ({ amount, currency: 'UAH' });

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

const variant = (id: string, sku: string, before: number, after: number) => ({
  id,
  sku,
  version: 3,
  attributes: {},
  before: uah(before),
  after: uah(after),
});

const PRICED: BulkProductPreviewItem = {
  productId: ID,
  version: 7,
  name: { uk: 'Льон' },
  measure: 'length',
  before: {},
  after: {},
  variants: [variant(ID, 'L-1', 23_900, 26_300), variant(OTHER, 'L-2', 23_900, 26_300)],
  problem: null,
  warnings: [],
};
const DRAFT: BulkProductPreviewItem = {
  ...PRICED,
  productId: OTHER,
  name: { uk: 'Ґудзик' },
  measure: 'piece',
  before: { status: 'draft' },
  after: { status: 'active' },
  variants: [],
  warnings: ['no_photo'],
};

describe('changeIn', () => {
  const price = (way: string, number: string, field = 'price') =>
    changeIn(form({ field, way, number }));

  it('reads percents and sums exactly, with a comma or a dot', () => {
    expect(price('percentUp', '7,5')).toEqual({
      field: 'price',
      change: { how: 'percent', basisPoints: 750 },
    });
    expect(price('percentDown', '10')).toEqual({
      field: 'price',
      change: { how: 'percent', basisPoints: -1_000 },
    });
    expect(price('amountDown', '15.50')).toEqual({
      field: 'price',
      change: { how: 'amount', amount: -1_550 },
    });
    expect(price('fixed', '1 249,90', 'samplePrice')).toEqual({
      field: 'samplePrice',
      change: { how: 'fixed', amount: 124_990 },
    });
  });

  it('reads the other changes', () => {
    expect(changeIn(form({ field: 'status', status: 'archived' }))).toEqual({
      field: 'status',
      status: 'archived',
    });
    expect(changeIn(form({ field: 'category', categoryId: CATEGORY }))).toEqual({
      field: 'category',
      categoryId: CATEGORY,
    });
    expect(price('remove', '', 'samplePrice')).toEqual({ field: 'samplePrice', change: null });
  });

  it('reads a sale, which only lowers and needs both its days (#752)', () => {
    const sale = (fields: Record<string, string>) =>
      changeIn(
        form({
          field: 'sale',
          way: 'percentDown',
          number: '20',
          startsOn: '2027-01-08',
          endsOn: '2027-01-15',
          ...fields,
        }),
        '2027-01-10',
      );
    const days = { startsOn: '2027-01-08', endsOn: '2027-01-15' };
    expect(sale({})).toEqual({
      field: 'sale',
      sale: { discount: { how: 'percent', basisPoints: -2_000 }, ...days },
    });
    expect(sale({ way: 'fixed', number: '99,90' })).toEqual({
      field: 'sale',
      sale: { discount: { how: 'fixed', amount: 9_990 }, ...days },
    });
    expect(changeIn(form({ field: 'sale', way: 'remove' }))).toEqual({ field: 'sale', sale: null });
    expect(sale({ way: 'percentUp' })).toBe('number');
    expect(sale({ number: '' })).toBe('number');
    expect(sale({ startsOn: '' })).toBe('startsOn');
    expect(sale({ endsOn: '' })).toBe('endsOn');
    expect(sale({ endsOn: '2027-01-07' })).toBe('endsBefore');
    expect(sale({ startsOn: '2027-01-01', endsOn: '2027-01-09' })).toBe('dayOver');
    expect(sale({ endsOn: '2027-01-10' })).toMatchObject({ field: 'sale' });
  });

  it('says what makes no sense', () => {
    for (const number of ['', '0', 'десять', '-5', '7,555']) {
      expect(price('percentUp', number), number).toBe('number');
    }
    expect(price('percentDown', '100')).toBe('number');
    expect(price('fixed', '249,95')).toBe('tenKopiykas');
    expect(changeIn(form({ field: 'category', categoryId: '' }))).toBe('category');
    // Only a sample price can be removed.
    expect(price('remove', '')).toBe('number');
  });
});

describe('what is sent', () => {
  it('is what the preview showed, and to undo it the old values with the new versions', () => {
    expect(editsOf([PRICED, DRAFT])).toEqual([
      {
        productId: ID,
        version: 7,
        variants: [
          { id: ID, version: 3, price: uah(26_300) },
          { id: OTHER, version: 3, price: uah(26_300) },
        ],
      },
      { productId: OTHER, version: 7, status: 'active', variants: [] },
    ]);
    const priced = {
      productId: ID,
      outcome: 'changed' as const,
      version: 7,
      variants: [
        { id: ID, version: 4 },
        { id: OTHER, version: 4 },
      ],
    };
    // One that was refused was not changed: nothing to undo.
    const refused = {
      productId: OTHER,
      outcome: 'stale_version' as const,
      version: null,
      variants: [],
    };
    expect(undoOf([PRICED, DRAFT], [priced, refused])).toEqual([
      {
        productId: ID,
        version: 7,
        variants: [
          { id: ID, version: 4, price: uah(23_900) },
          { id: OTHER, version: 4, price: uah(23_900) },
        ],
      },
    ]);
    const sample = { ...DRAFT, before: { samplePrice: null }, after: { samplePrice: uah(3_000) } };
    const done = { productId: OTHER, outcome: 'changed' as const, version: 8, variants: [] };
    expect(undoOf([sample], [done])).toEqual([
      { productId: OTHER, version: 8, samplePrice: null, variants: [] },
    ]);
  });

  it('sends a new sale, and puts the old one or none back (#752)', () => {
    const days = { startsOn: '2027-01-08', endsOn: '2027-01-15' };
    const [now, old] = [
      { price: uah(20_000), ...days },
      { price: uah(18_000), ...days },
    ];
    const item: BulkProductPreviewItem = {
      ...PRICED,
      variants: [
        { ...variant(ID, 'L-1', 23_900, 23_900), sale: { before: null, after: now } },
        { ...variant(OTHER, 'L-2', 23_900, 23_900), sale: { before: old, after: now } },
      ],
    };
    expect(editsOf([item])[0]?.variants).toEqual([
      { id: ID, version: 3, sale: now },
      { id: OTHER, version: 3, sale: now },
    ]);
    const done = {
      productId: ID,
      outcome: 'changed' as const,
      version: 7,
      variants: [
        { id: ID, version: 4 },
        { id: OTHER, version: 4 },
      ],
    };
    expect(undoOf([item], [done])[0]?.variants).toEqual([
      { id: ID, version: 4, sale: null },
      { id: OTHER, version: 4, sale: old },
    ]);
    // The same prices, but not the same sale before: two lines.
    expect(priceLines(item).map(({ skus }) => skus)).toEqual([['L-1'], ['L-2']]);
  });

  it('shows one line for the colours that cost the same', () => {
    const dearer = variant(CATEGORY, 'L-3', 30_000, 33_000);
    expect(priceLines({ variants: [...PRICED.variants, dearer] })).toEqual([
      { before: uah(23_900), after: uah(26_300), skus: ['L-1', 'L-2'] },
      { before: uah(30_000), after: uah(33_000), skus: ['L-3'] },
    ]);
  });
});

describe('the actions', () => {
  const answer = (data: unknown, status = 200) =>
    status === 200
      ? { data, response: new Response(null) }
      : { error: data, response: new Response(null, { status }) };
  const change = { field: 'status', status: 'active' } as const;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('tell too many products from other refusals', async () => {
    post.mockResolvedValueOnce(answer({ items: [PRICED] }));
    expect(await previewBulk({ products: { filter: {} }, change })).toEqual([PRICED]);
    post.mockResolvedValueOnce(
      answer(
        {
          type: 'about:blank',
          title: 'Conflict',
          status: 409,
          code: 'too_many_products',
          instance: '/admin/products/bulk/preview',
          requestId: 'r',
        },
        409,
      ),
    );
    expect(await previewBulk({ products: { filter: {} }, change })).toBe('too_many_products');
    post.mockRejectedValueOnce(new TypeError('fetch failed'));
    expect(await previewBulk({ products: { filter: {} }, change })).toBe('unavailable');
    expect(await previewBulk({ products: { ids: [] }, change })).toBe('generic');
    expect(post).toHaveBeenCalledTimes(3);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('do not claim to know what was saved without an answer', async () => {
    post.mockRejectedValueOnce(new TypeError('fetch failed'));
    expect(await saveBulk(editsOf([DRAFT]))).toBeNull();
    expect(refresh).toHaveBeenCalledOnce();
    expect(await saveBulk([])).toBe('notSaved');
    expect(post).toHaveBeenCalledOnce();

    // Some of the products may be saved before the server fails, none when it refuses the request.
    post.mockResolvedValueOnce(answer({}, 500));
    expect(await saveBulk(editsOf([DRAFT]))).toBeNull();
    post.mockResolvedValueOnce(answer({}, 413));
    expect(await saveBulk(editsOf([DRAFT]))).toBe('notSaved');
  });

  it('send many products in several requests, each small enough', () => {
    const [edit] = editsOf([PRICED]);
    if (edit === undefined) throw new Error('No edit');
    const edits = Array.from({ length: 5 }, () => edit);
    const { length } = JSON.stringify(edit);
    expect(requestsOf(edits, 2 * length).map((request) => request.length)).toEqual([2, 2, 1]);
    expect(requestsOf(edits, 1).flat()).toEqual(edits);
    expect(requestsOf(edits)).toEqual([edits]);
    expect(requestsOf([])).toEqual([]);
  });
});

describe('what staff see', () => {
  const html = (element: ReturnType<typeof createElement>) =>
    renderToStaticMarkup(
      createElement(NextIntlClientProvider, {
        locale: 'uk',
        messages,
        timeZone: 'Europe/Kyiv',
        children: element,
      }),
    ).replaceAll(/[\u00a0\u202f]|&nbsp;/g, ' ');

  it('old and new values, warnings, and why the rest stays', () => {
    const same = {
      ...DRAFT,
      productId: CATEGORY,
      name: { uk: 'Нитка' },
      problem: 'unchanged',
    } as const;
    const shown = html(
      createElement(BulkPreview, {
        items: [PRICED, DRAFT, same],
        categories: [],
        busy: false,
        onSave: () => undefined,
      }),
    );
    for (const text of [
      '>239,00 ₴/м<',
      '>263,00 ₴/м<',
      '>Чернетка<',
      '>У продажу<',
      'Немає фото',
      'Змінити 2 товари',
      'Залишаться як є: 1',
      'Нитка<',
      '— уже так і є',
    ]) {
      expect(shown).toContain(text);
    }
  });

  it('how many were changed, and which were not', () => {
    const shown = html(
      createElement(BulkResult, {
        items: [PRICED, DRAFT],
        results: [
          { productId: ID, outcome: 'changed', version: 7, variants: [] },
          { productId: OTHER, outcome: 'stale_version', version: null, variants: [] },
        ],
        undone: false,
      }),
    );
    expect(shown).toContain('Змінено товарів: 1.');
    expect(shown).toMatch(/Ґудзик<\/a>: його щойно змінив хтось інший/);
  });
});
