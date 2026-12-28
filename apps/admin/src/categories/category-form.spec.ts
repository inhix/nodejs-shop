import type { AdminCategoryListItem } from '@shop/contracts';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import messages from '../../messages/uk.json';
import { CategoryDelete } from './category-delete';
import { CategoryForm } from './category-form';
import { deleteCategory, saveCategory } from './category-form-actions';
import { parentOptions } from './category-tree';

const { refresh, redirect } = vi.hoisted(() => ({
  refresh: vi.fn(),
  redirect: vi.fn((to: string) => {
    throw new Error(`redirect ${to}`);
  }),
}));
vi.mock('next/cache', () => ({ refresh }));
vi.mock('next/navigation', () => ({ redirect }));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined }),
}));

const id = (n: number) => `01937a5e-0000-7000-8000-00000000000${String(n)}`;

function category(n: number, parent: number | null, sortOrder = 0): AdminCategoryListItem {
  return {
    id: id(n),
    parentId: parent === null ? null : id(parent),
    slug: `c-${String(n)}`,
    name: { uk: `Назва ${String(n)}`, en: `Name ${String(n)}` },
    description: null,
    seoTitle: null,
    seoDescription: null,
    sortOrder,
    imageUrl: null,
    imageCopies: [],
    version: 3,
    productCount: 0,
    createdAt: '2026-12-24T10:00:00.000Z',
    updatedAt: '2026-12-24T10:00:00.000Z',
  };
}

/** 1 → 2 → 3 → 4 (the deepest level), and 5 → 6. */
const ITEMS = [
  category(1, null),
  category(2, 1),
  category(3, 2),
  category(4, 3),
  category(5, null, 7),
  category(6, 5),
];

describe('parentOptions', () => {
  const ids = (movingId?: string) => parentOptions(ITEMS, movingId).map((option) => option.id);

  it('offers a new category every parent that is not at the deepest level', () => {
    expect(ids()).toEqual([id(1), id(2), id(3), id(5), id(6)]);
  });

  it('never offers the category itself, what is below it, or a place too deep for its subtree', () => {
    // 5 brings 6 along, so it needs two levels.
    expect(ids(id(5))).toEqual([id(1), id(2)]);
    // 2 brings two levels along: it fits under a top-level category only.
    expect(ids(id(2))).toEqual([id(1), id(5)]);
  });
});

describe('the category form', () => {
  const show = (children: ReactElement) => {
    const props = { locale: 'uk' as const, messages, timeZone: 'Europe/Kyiv', children };
    return renderToStaticMarkup(createElement(NextIntlClientProvider, props));
  };
  const words = messages.CategoryForm;

  it('warns before the address of an existing category is changed, not for a new one', () => {
    const parents = parentOptions(ITEMS);
    const existing = show(createElement(CategoryForm, { category: category(5, null), parents }));
    expect(existing).toContain(words.slugWarning);
    expect(existing).toContain('/catalog/c-5');
    const fresh = show(createElement(CategoryForm, { parents, parentId: id(5) }));
    expect(fresh).not.toContain(words.slugWarning);
    expect(fresh).toContain(`<input type="hidden" name="parentId" value="${id(5)}"/>`);
  });

  it('offers the text and the search fields once a category is saved (#630)', () => {
    const parents = parentOptions(ITEMS);
    const saved = {
      ...category(5, null),
      description: { uk: 'Льон дихає.' },
      seoTitle: { uk: 'Л'.repeat(61) },
    };
    const existing = show(createElement(CategoryForm, { category: saved, parents }));
    expect(existing).toContain('name="descriptionUk" value="Льон дихає."');
    // Readable before the editor starts.
    expect(existing).toContain('<p>Льон дихає.</p>');
    // Longer than Google shows: said, and cut in the preview.
    expect(existing).toContain('61 символ. Google показує приблизно 60');
    expect(existing).toContain(`${'Л'.repeat(60)}…`);
    // English has no texts of its own: its name, and the Ukrainian text.
    expect(existing).toContain('Name 5</p>');
    expect(existing).toContain('/en/catalog/c-5');
    expect(show(createElement(CategoryForm, { parents }))).not.toContain(words.descriptionUk);
  });

  it('offers to delete only an empty category', () => {
    const empty = createElement(CategoryDelete, { category: category(4, 3), subcategories: 0 });
    expect(show(empty)).toContain(words.delete.confirm);
    const full = { ...category(4, 3), productCount: 2 };
    const shown = show(createElement(CategoryDelete, { category: full, subcategories: 1 }));
    expect(shown).not.toContain(words.delete.confirm);
    expect(shown).toContain('товари (2) і підкатегорії (1)');
  });
});

describe('category actions', () => {
  beforeEach(() => {
    vi.stubEnv('API_URL', 'http://api.test');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  function stubApi(answer: () => Response) {
    const sent: { call: string; body: unknown }[] = [];
    vi.stubGlobal('fetch', async (request: Request) => {
      if (request.method === 'GET') return Response.json({ items: ITEMS });
      const { pathname, search } = new URL(request.url);
      const body = await request.text();
      sent.push({
        call: `${request.method} ${pathname}${search}`,
        body: body === '' ? undefined : (JSON.parse(body) as unknown),
      });
      return answer();
    });
    return sent;
  }

  const refusal =
    (status: number, code: string, more = {}) =>
    () =>
      Response.json(
        { type: 'about:blank', title: 'x', status, code, instance: '/x', ...more },
        { status },
      );

  function form(fields: Record<string, string>): FormData {
    const data = new FormData();
    for (const [name, value] of Object.entries(fields)) data.set(name, value);
    return data;
  }

  const NEW = { nameUk: ' Льон ', nameEn: '', parentId: '', slug: '' };
  const OLD = { id: id(6), version: '3', nameUk: 'Льон', nameEn: 'Linen', slug: 'linen' };

  it('creates a category after its siblings, then shows the tree', async () => {
    const sent = stubApi(() => Response.json(category(7, null), { status: 201 }));

    await expect(saveCategory({}, form(NEW))).rejects.toThrow('redirect /categories?done=created');

    expect(sent).toEqual([
      {
        call: 'POST /admin/categories',
        body: {
          name: { uk: 'Льон' },
          description: null,
          seoTitle: null,
          seoDescription: null,
          parentId: null,
          sortOrder: 8,
        },
      },
    ]);
  });

  it('saves a change based on the version shown, and leaves its place alone', async () => {
    const sent = stubApi(() => Response.json(category(6, 5)));

    expect(await saveCategory({}, form({ ...OLD, parentId: id(5) }))).toEqual({ saved: true });

    expect(sent).toEqual([
      {
        call: `PATCH /admin/categories/${id(6)}`,
        body: {
          version: 3,
          name: { uk: 'Льон', en: 'Linen' },
          description: null,
          seoTitle: null,
          seoDescription: null,
          slug: 'linen',
          parentId: id(5),
        },
      },
    ]);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('saves the text with its paragraphs and the search fields on one line (#630)', async () => {
    const sent = stubApi(() => Response.json(category(6, 5)));
    const texts = {
      descriptionUk: 'Льон дихає.\r\n\r\nНа літо.',
      descriptionEn: 'Linen breathes.',
      descriptionRu: 'Лён дышит.',
      seoTitleUk: 'Льон на метраж',
      seoDescriptionUk: 'Відріз\r\nвід 0,5 м',
      seoDescriptionEn: 'Cut from 0.5 m',
    };
    await saveCategory({}, form({ ...OLD, parentId: id(5), ...texts }));
    expect(sent[0]?.body).toMatchObject({
      description: { uk: 'Льон дихає.\n\nНа літо.', en: 'Linen breathes.', ru: 'Лён дышит.' },
      seoTitle: { uk: 'Льон на метраж' },
      seoDescription: { uk: 'Відріз від 0,5 м', en: 'Cut from 0.5 m' },
    });
  });

  it('puts a moved category last under its new parent', async () => {
    const sent = stubApi(() => Response.json(category(6, null)));

    await saveCategory({}, form({ ...OLD, parentId: '' }));

    expect(sent[0]?.body).toMatchObject({ parentId: null, sortOrder: 8 });
  });

  it.each([
    ['no name', { nameUk: ' ' }, { nameUk: 'name_required' }],
    ['a long name', { nameEn: 'x'.repeat(201) }, { nameEn: 'name_too_long' }],
    ['a long Russian name', { nameRu: 'x'.repeat(201) }, { nameRu: 'name_too_long' }],
    ['an address with capitals', { slug: 'Linen' }, { slug: 'slug_format' }],
    [
      'an English text alone',
      { descriptionEn: 'Linen', seoTitleEn: 'Linen', seoDescriptionEn: 'Linen' },
      {
        descriptionUk: 'description_uk_required',
        seoTitleUk: 'seo_uk_required',
        seoDescriptionUk: 'seo_uk_required',
      },
    ],
    [
      'a Russian text alone',
      { descriptionRu: 'Лён', seoTitleRu: 'Лён' },
      { descriptionUk: 'description_uk_required', seoTitleUk: 'seo_uk_required' },
    ],
    [
      'texts that are too long',
      {
        descriptionUk: 'x'.repeat(10_001),
        seoTitleUk: 'x'.repeat(201),
        seoDescriptionUk: 'x',
        seoDescriptionEn: 'x'.repeat(501),
        descriptionRu: 'x'.repeat(10_001),
        seoTitleRu: 'x'.repeat(201),
      },
      {
        descriptionUk: 'description_invalid',
        seoTitleUk: 'seo_invalid',
        seoDescriptionEn: 'seo_invalid',
        descriptionRu: 'description_invalid',
        seoTitleRu: 'seo_invalid',
      },
    ],
    ['a parent that is not an ID', { parentId: 'x' }, { parentId: 'unknown_category' }],
  ])('sends nothing with %s, and keeps what was typed', async (_case, fields, errors) => {
    const sent = stubApi(() => Response.json({}));

    const state = await saveCategory({}, form({ ...NEW, ...fields }));

    expect(state.errors).toEqual(errors);
    expect(state.typed).toBeDefined();
    expect(sent).toEqual([]);
  });

  it('asks for an address when an existing one is emptied', async () => {
    const sent = stubApi(() => Response.json({}));
    expect(await saveCategory({}, form({ ...OLD, parentId: '', slug: '' }))).toMatchObject({
      errors: { slug: 'slug_required' },
    });
    expect(sent).toEqual([]);
  });

  it.each([
    ['slug_taken', { errors: { slug: 'slug_taken' } }],
    ['category_too_deep', { errors: { parentId: 'category_too_deep' } }],
    ['category_cycle', { errors: { parentId: 'category_cycle' } }],
    ['stale_version', { problem: 'stale_version' }],
    ['something_new', { problem: 'generic' }],
  ])('explains %s', async (code, expected) => {
    stubApi(refusal(409, code));
    const state = await saveCategory({}, form({ ...OLD, parentId: '' }));
    expect(state).toMatchObject({ ...expected, typed: { nameUk: 'Льон' } });
  });

  it('puts a refused field of a 400 at that field', async () => {
    const errors = [{ in: 'body', pointer: '/slug', code: 'slug_required', detail: 'x' }];
    stubApi(refusal(400, 'validation_error', { errors }));
    expect(await saveCategory({}, form({ ...NEW, nameUk: '!!!' }))).toMatchObject({
      errors: { slug: 'slug_required' },
    });
  });

  it('deletes the version shown, then shows the tree', async () => {
    const sent = stubApi(() => new Response(null, { status: 204 }));
    await expect(deleteCategory({}, form(OLD))).rejects.toThrow(
      'redirect /categories?done=deleted',
    );
    expect(sent[0]?.call).toBe(`DELETE /admin/categories/${id(6)}?version=3`);
  });

  it('says why a category was not deleted', async () => {
    stubApi(refusal(409, 'category_not_empty'));
    expect(await deleteCategory({}, form(OLD))).toEqual({ problem: 'category_not_empty' });
    expect(refresh).toHaveBeenCalledOnce();
  });
});
