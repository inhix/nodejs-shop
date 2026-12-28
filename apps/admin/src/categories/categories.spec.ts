import type { AdminCategoryListItem } from '@shop/contracts';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import messages from '../../messages/uk.json';
import { moveCategory } from './category-order-actions';
import { withDrop } from '../staff/list-order';
import { categoryTree, droppedOrder, movedOrder } from './category-tree';
import { CategoryTreeView } from './category-tree-view';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/cache', () => ({ refresh }));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined }),
}));

const id = (n: number) => `01937a5e-0000-7000-8000-00000000000${String(n)}`;

function category(n: number, parent: number | null, uk: string, more = {}): AdminCategoryListItem {
  return {
    id: id(n),
    parentId: parent === null ? null : id(parent),
    slug: `c-${String(n)}`,
    name: { uk, en: `English ${String(n)}` },
    description: null,
    seoTitle: null,
    seoDescription: null,
    sortOrder: 0,
    imageUrl: null,
    imageCopies: [],
    version: 1,
    productCount: 0,
    createdAt: '2026-12-24T10:00:00.000Z',
    updatedAt: '2026-12-24T10:00:00.000Z',
    ...more,
  };
}

const FABRIC = category(1, null, 'Тканини', { productCount: 1 });
const LINEN = category(2, 1, 'Льон', { productCount: 3, name: { uk: 'Льон' } });
const COTTON = category(3, 1, 'Бавовна', { productCount: 1 });
const SHOES = category(4, null, 'Взуття');
const ITEMS = [FABRIC, LINEN, COTTON, SHOES];

describe('the category tree', () => {
  it('nests categories in the order given and adds up their products', () => {
    const tree = categoryTree(ITEMS);
    expect(tree.map((node) => [node.category.id, node.totalProducts])).toEqual([
      [id(1), 5],
      [id(4), 0],
    ]);
    expect(tree[0]?.children.map((node) => node.category.id)).toEqual([id(2), id(3)]);
  });

  it('moves a category among its siblings only, and not past the edge', () => {
    expect(movedOrder(ITEMS, SHOES, 'up')).toEqual({
      parentId: null,
      ids: [id(4), id(1)],
      place: 1,
    });
    expect(movedOrder(ITEMS, LINEN, 'down')).toEqual({
      parentId: id(1),
      ids: [id(3), id(2)],
      place: 2,
    });
    expect(movedOrder(ITEMS, LINEN, 'up')).toBeNull();
    expect(movedOrder(ITEMS, SHOES, 'down')).toBeNull();
  });
});

describe('dropping a category', () => {
  const VISCOSE = category(5, 1, 'Віскоза');
  const items = [...ITEMS, VISCOSE];

  it('puts it before a sibling, or last, and nowhere when that sibling is gone', () => {
    const order = (beforeId: string | null) => droppedOrder(items, LINEN, beforeId);
    expect(order(id(5))).toEqual({ parentId: id(1), ids: [id(3), id(2), id(5)], place: 2 });
    expect(order(null)).toEqual({ parentId: id(1), ids: [id(3), id(5), id(2)], place: 3 });
    // A top-level category is not a sibling.
    expect(order(id(4))).toBeNull();
  });

  it('shows the drop at once, with its subcategories', () => {
    const names = (beforeId: string | null) =>
      categoryTree(withDrop(items, { id: id(1), beforeId })).map((node) => [
        node.category.name.uk,
        node.children.length,
      ]);
    expect(names(null)).toEqual([
      ['Взуття', 0],
      ['Тканини', 3],
    ]);
    expect(withDrop(items, { id: id(9), beforeId: null })).toBe(items);
  });
});

describe('CategoryTreeView', () => {
  const show = (items: readonly AdminCategoryListItem[]) => {
    const children = createElement(CategoryTreeView, { items });
    const props = { locale: 'uk' as const, messages, timeZone: 'Europe/Kyiv', children };
    return renderToStaticMarkup(createElement(NextIntlClientProvider, props));
  };

  it('shows every name, which translations are missing, and the products', () => {
    const shown = show(ITEMS);
    for (const text of [
      'Тканини',
      'English 1',
      '5 товарів',
      '3 товари',
      '1 товар',
      'немає товарів',
    ]) {
      expect(shown).toContain(text);
    }
    expect(shown.split(messages.Categories.noName.en)).toHaveLength(2);
    expect(shown.split(messages.Categories.noName.ru)).toHaveLength(ITEMS.length + 1);
  });

  it('names each button after its category, and has none for an only one', () => {
    expect(show(ITEMS)).toContain('aria-label="Нижче: Льон"');
    expect(show([FABRIC])).not.toContain('<button');
  });
});

describe('moveCategory', () => {
  beforeEach(() => {
    vi.stubEnv('API_URL', 'http://api.test');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    refresh.mockClear();
  });

  function stubApi(items: AdminCategoryListItem[], order = () => Response.json({ items })) {
    const sent: unknown[] = [];
    vi.stubGlobal('fetch', async (request: Request) => {
      if (request.method === 'GET') return Response.json({ items });
      sent.push([new URL(request.url).pathname, JSON.parse(await request.text())]);
      return order();
    });
    return sent;
  }

  const press = (value: string) => {
    const form = new FormData();
    form.set('move', value);
    return moveCategory({}, form);
  };

  it("sends the parent's whole new order, from the list as it is now", async () => {
    // A colleague put cotton first since the page was loaded.
    const sent = stubApi([FABRIC, COTTON, LINEN, SHOES]);

    expect(await press(`up:${id(2)}`)).toEqual({ moved: { name: 'Льон', place: 1, count: 2 } });

    expect(sent).toEqual([['/admin/categories/order', { parentId: id(1), ids: [id(2), id(3)] }]]);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('saves a drop against the list as it is now', async () => {
    const sent = stubApi([FABRIC, COTTON, LINEN, SHOES]);
    expect(await press(`before:${id(2)}:${id(3)}`)).toEqual({
      moved: { name: 'Льон', place: 1, count: 2 },
    });
    expect(await press(`last:${id(3)}`)).toMatchObject({ moved: { place: 2 } });
    expect(sent).toEqual([
      ['/admin/categories/order', { parentId: id(1), ids: [id(2), id(3)] }],
      ['/admin/categories/order', { parentId: id(1), ids: [id(2), id(3)] }],
    ]);
  });

  it('sends nothing when the category it was dropped before is gone', async () => {
    const sent = stubApi(ITEMS);
    expect(await press(`before:${id(2)}:${id(9)}`)).toEqual({ problem: 'categories_changed' });
    expect(sent).toEqual([]);
  });

  it('sends nothing at the edge, or for a category that is gone', async () => {
    const sent = stubApi(ITEMS);
    expect(await press(`up:${id(1)}`)).toEqual({ edge: 'Тканини' });
    expect(await press(`up:${id(9)}`)).toEqual({ problem: 'categories_changed' });
    expect(await press('sideways:1')).toEqual({ problem: 'generic' });
    expect(sent).toEqual([]);
  });

  it.each([
    [409, 'categories_changed', 'categories_changed'],
    [403, 'forbidden', 'forbidden'],
    [500, 'internal_error', 'generic'],
  ])('explains a refusal (%i %s)', async (status, code, problem) => {
    const body = { type: 'about:blank', title: 'x', status, code, instance: '/x' };
    stubApi(ITEMS, () => Response.json(body, { status }));

    expect(await press(`up:${id(4)}`)).toEqual({ problem });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('says when the shop did not answer', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('fetch failed')));
    expect(await press(`up:${id(4)}`)).toEqual({ problem: 'unavailable' });
  });
});
