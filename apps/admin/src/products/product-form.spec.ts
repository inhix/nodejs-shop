import type { AdminProduct } from '@shop/contracts';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import messages from '../../messages/uk.json';
import { NewProductForm } from './new-product-form';
import { detailsInput } from './product-details-input';
import { createProduct, deleteProduct, saveProduct } from './product-form-actions';
import { fieldsOf, missingForSale } from './product-form-state';
import { ProductForm } from './product-form';
import { ProductVariants } from './product-variants';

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
const AT = '2026-12-24T10:00:00.000Z';
const uah = (amount: number) => ({ amount, currency: 'UAH' });
const stock = (available: number) => ({ onHand: available, reserved: 0, available, version: 1 });

const VARIANT: AdminProduct['variants'][number] = {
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

const PRODUCT: AdminProduct = {
  id: id(1),
  categoryId: id(2),
  slug: 'lon',
  name: { uk: 'Льон', en: 'Linen' },
  description: null,
  seoTitle: null,
  seoDescription: null,
  status: 'draft',
  samplePrice: null,
  version: 3,
  createdAt: AT,
  updatedAt: AT,
  details: null,
  variants: [VARIANT],
  images: [],
};

const PHOTO: AdminProduct['images'][number] = {
  id: id(6),
  productId: id(1),
  variantId: null,
  key: 'products/a.webp',
  url: 'https://media.shop.test/products/a.webp',
  copies: [],
  alt: null,
  sortOrder: 0,
  version: 1,
  createdAt: AT,
  updatedAt: AT,
};

it('missingForSale: a photo, and enough of some variant for its smallest cut', () => {
  expect(missingForSale(PRODUCT)).toEqual(['photo', 'stock']);
  const almost = { ...PRODUCT, images: [PHOTO], variants: [{ ...VARIANT, stock: stock(4) }] };
  expect(missingForSale(almost)).toEqual(['stock']);
  const ready = { ...almost, variants: [VARIANT, { ...VARIANT, stock: stock(5) }] };
  expect(missingForSale(ready)).toEqual([]);
});

it('fieldsOf: saved details as the form holds and sends them back', () => {
  const sentBack = {
    composition: [
      { fibre: 'linen' as const, percent: 55 },
      { fibre: 'cotton' as const, percent: 45 },
    ],
    widthCm: 150,
    densityGsm: null,
    pattern: 'plain' as const,
    care: { uk: 'Прати' },
    extra: [{ label: { uk: 'Плетіння' }, value: { uk: 'полотняне', en: 'plain' } }],
  };
  const details = { ...sentBack, fibreGroup: 'mixed' as const };
  const fields = fieldsOf({ ...PRODUCT, details, samplePrice: uah(2550) });
  expect(fields).toMatchObject({ widthCm: '150', densityGsm: '', samplePrice: '25,50' });
  expect(detailsInput(fields)).toEqual({
    ...sentBack,
    // In the fibre list's order; the API sorts them by share.
    composition: details.composition.toReversed(),
  });
});

describe('the product forms', () => {
  const categories = [{ id: id(2), name: 'Тканини', level: 1 }];
  const show = (children: ReactElement) => {
    const props = { locale: 'uk' as const, messages, timeZone: 'Europe/Kyiv', children };
    return renderToStaticMarkup(createElement(NextIntlClientProvider, props));
  };

  it('asks for width, density and a sample price only for fabric', () => {
    const fabric = show(
      createElement(ProductForm, { product: PRODUCT, categories, canSuggest: true, templates: [] }),
    );
    const piece = {
      ...PRODUCT,
      variants: [{ ...VARIANT, measure: 'piece' as const, pricePerMetre: null }],
    };
    const shown = show(
      createElement(ProductForm, { product: piece, categories, canSuggest: false, templates: [] }),
    );
    for (const name of ['widthCm', 'densityGsm', 'samplePrice']) {
      expect(fabric).toContain(`name="${name}"`);
      expect(shown).not.toContain(`name="${name}"`);
    }
    expect(shown).toContain(messages.ProductForm.composition);
    // The helper's buttons are there only when the shop has the helper.
    expect(fabric).toContain(messages.ProductTexts.actions.write);
    expect(shown).not.toContain(messages.ProductTexts.actions.write);
  });

  it('warns before the address of an existing product is changed, not for a new one', () => {
    const existing = show(
      createElement(ProductForm, { product: PRODUCT, categories, canSuggest: true, templates: [] }),
    );
    expect(existing).toContain(messages.ProductForm.slugWarning);
    expect(existing).toContain('value="Linen"');
    const fresh = show(
      createElement(NewProductForm, { categories, categoryId: id(2), templates: [] }),
    );
    expect(fresh).not.toContain(messages.ProductForm.slugWarning);
    expect(fresh).toContain(`<input type="hidden" name="categoryId" value="${id(2)}"/>`);
  });
});

describe('product actions', () => {
  beforeEach(() => {
    vi.stubEnv('API_URL', 'http://api.test');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  /** Answers reads with `now` and writes with `answer`; returns the writes. */
  function stubApi(answer: () => Response, now: AdminProduct = PRODUCT) {
    const sent: { call: string; body: unknown }[] = [];
    vi.stubGlobal('fetch', async (request: Request) => {
      if (request.method === 'GET') return Response.json(now);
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

  const saved = () => Response.json(PRODUCT);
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

  const NEW = {
    nameUk: ' Льон ',
    categoryId: id(2),
    measure: 'length',
    sku: 'LEN-1',
    price: '1 250,50',
    slug: '',
    template: '',
  };
  const OLD = {
    id: id(1),
    version: '3',
    nameUk: 'Льон',
    nameEn: '',
    nameRu: '',
    descriptionUk: 'Рядок\r\nще один',
    descriptionEn: '',
    descriptionRu: '',
    categoryId: id(2),
    status: 'draft',
    slug: 'lon',
    composition: '[]',
    widthCm: '',
    densityGsm: '',
    pattern: '',
    careUk: '',
    careEn: '',
    careRu: '',
    extra: '[]',
    samplePrice: '',
    seoTitleUk: '',
    seoTitleEn: '',
    seoTitleRu: '',
    seoDescriptionUk: '',
    seoDescriptionEn: '',
    seoDescriptionRu: '',
  };

  it('creates a draft with its first variant, then opens it', async () => {
    const sent = stubApi(() => Response.json(PRODUCT, { status: 201 }));
    await expect(createProduct({}, form(NEW))).rejects.toThrow(
      `redirect /products/${id(1)}?done=created`,
    );
    await expect(createProduct({}, form({ ...NEW, measure: 'piece' }))).rejects.toThrow('redirect');
    expect(sent).toMatchObject([
      {
        call: 'POST /admin/products',
        body: {
          name: { uk: 'Льон' },
          status: 'draft',
          variants: [{ measure: 'length', sku: 'LEN-1', pricePerMetre: uah(125_050) }],
        },
      },
      { body: { variants: [{ measure: 'piece', price: uah(125_050) }] } },
    ]);
    expect(sent[0]?.body).not.toHaveProperty('slug');
    // The template's fields have no values to save: the product's page gets its ID.
    await expect(createProduct({}, form({ ...NEW, template: id(7) }))).rejects.toThrow(
      `redirect /products/${id(1)}?done=created&template=${id(7)}`,
    );
  });

  it('marks what is wrong with a new product and sends nothing', async () => {
    const sent = stubApi(saved);
    const errors = async (fields: Partial<typeof NEW>) =>
      (await createProduct({}, form({ ...NEW, ...fields }))).errors;
    expect(
      await errors({ nameUk: '', categoryId: '', measure: '', sku: '', price: '', slug: 'Льон' }),
    ).toEqual({
      nameUk: 'name_required',
      categoryId: 'category_required',
      measure: 'measure_required',
      sku: 'sku_required',
      price: 'price_format',
      slug: 'slug_format',
    });
    expect(await errors({ sku: '' })).toEqual({ sku: 'sku_required' });
    expect(await errors({ sku: 'льон 1' })).toEqual({ sku: 'sku_format' });
    expect(await errors({ price: 'сто' })).toEqual({ price: 'price_format' });
    // Fabric is sold by 10 cm, so its price per metre must divide by ten.
    expect(await errors({ price: '250,55' })).toEqual({ price: 'price_step' });
    expect(sent).toEqual([]);
  });

  it('puts the refusals about a field at the field, keeping what was typed', async () => {
    stubApi(refusal(409, 'sku_taken'));
    expect(await createProduct({}, form(NEW))).toMatchObject({
      errors: { sku: 'sku_taken' },
      typed: { price: '1 250,50' },
    });
    stubApi(refusal(409, 'slug_taken'));
    expect(await createProduct({}, form(NEW))).toMatchObject({ errors: { slug: 'slug_taken' } });
    stubApi(
      refusal(400, 'validation_error', {
        errors: [{ in: 'body', pointer: '/categoryId', code: 'unknown_category', detail: 'x' }],
      }),
    );
    expect(await saveProduct({}, form(OLD))).toMatchObject({
      errors: { categoryId: 'unknown_category' },
    });
  });

  it('saves every field, an emptied one as nothing', async () => {
    const sent = stubApi(saved);
    expect(await saveProduct({}, form(OLD))).toEqual({ saved: true });
    await saveProduct({}, form({ ...OLD, nameEn: 'Linen', nameRu: 'Лён', descriptionUk: '' }));
    expect(sent).toEqual([
      {
        call: `PATCH /admin/products/${id(1)}`,
        body: {
          version: 3,
          categoryId: id(2),
          name: { uk: 'Льон' },
          description: { uk: 'Рядок\nще один' },
          slug: 'lon',
          status: 'draft',
          details: {
            composition: null,
            widthCm: null,
            densityGsm: null,
            pattern: null,
            care: null,
            extra: [],
          },
          samplePrice: null,
          seoTitle: null,
          seoDescription: null,
        },
      },
      expect.objectContaining({
        body: expect.objectContaining({
          name: { uk: 'Льон', en: 'Linen', ru: 'Лён' },
          description: null,
        }) as unknown,
      }),
    ]);
  });

  it('marks what is wrong with a saved product', async () => {
    const sent = stubApi(saved);
    const errors = async (fields: Partial<typeof OLD>) =>
      (await saveProduct({}, form({ ...OLD, ...fields }))).errors;
    expect(await errors({ nameUk: '', nameEn: 'x'.repeat(201), slug: '' })).toEqual({
      nameUk: 'name_required',
      nameEn: 'name_invalid',
      slug: 'slug_required',
    });
    expect(await errors({ descriptionUk: '', descriptionEn: 'Soft' })).toEqual({
      descriptionUk: 'description_uk_required',
    });
    const long = 'x'.repeat(10_001);
    expect(
      await errors({ nameRu: long, descriptionRu: long, careUk: 'Прати', careRu: long }),
    ).toEqual({
      nameRu: 'name_invalid',
      descriptionRu: 'description_invalid',
      careRu: 'care_invalid',
    });
    expect(await errors({ descriptionUk: '', descriptionRu: 'Мягкий' })).toEqual({
      descriptionUk: 'description_uk_required',
    });
    expect(await errors({ descriptionUk: 'x'.repeat(10_001) })).toEqual({
      descriptionUk: 'description_invalid',
    });
    expect(await errors({ seoTitleEn: 'Linen', seoDescriptionUk: 'x'.repeat(501) })).toEqual({
      seoTitleUk: 'seo_uk_required',
      seoDescriptionUk: 'seo_invalid',
    });
    expect(sent).toEqual([]);
  });

  it('saves how the page looks in Google (#630)', async () => {
    const sent = stubApi(saved);
    await saveProduct(
      {},
      form({ ...OLD, seoTitleUk: 'Льон для сукні', seoTitleEn: 'Linen', seoTitleRu: 'Лён' }),
    );
    expect(sent[0]?.body).toMatchObject({
      seoTitle: { uk: 'Льон для сукні', en: 'Linen', ru: 'Лён' },
      seoDescription: null,
    });
  });

  const ROW = { labelUk: 'Плетіння', valueUk: 'полотняне', labelEn: '', valueEn: '' };

  it('saves the fabric details and the sample price', async () => {
    const sent = stubApi(saved);
    const fields = {
      composition: '[["cotton","45"],["linen","55"]]',
      widthCm: '150',
      densityGsm: '185',
      pattern: 'stripes',
      careUk: 'Прати за 30°',
      careEn: 'Wash at 30°',
      careRu: 'Стирать при 30°',
      extra: JSON.stringify([
        ROW,
        { ...ROW, labelEn: 'Weave', valueEn: 'plain', valueRu: 'полотняное' },
      ]),
      samplePrice: '25',
    };
    expect(await saveProduct({}, form({ ...OLD, ...fields }))).toEqual({ saved: true });
    expect(sent[0]?.body).toMatchObject({
      details: {
        composition: [
          { fibre: 'cotton', percent: 45 },
          { fibre: 'linen', percent: 55 },
        ],
        widthCm: 150,
        densityGsm: 185,
        pattern: 'stripes',
        care: { uk: 'Прати за 30°', en: 'Wash at 30°', ru: 'Стирать при 30°' },
        extra: [
          { label: { uk: 'Плетіння' }, value: { uk: 'полотняне' } },
          {
            label: { uk: 'Плетіння', en: 'Weave' },
            value: { uk: 'полотняне', en: 'plain', ru: 'полотняное' },
          },
        ],
      },
      samplePrice: uah(2500),
    });
  });

  it.each([
    [{ composition: '[["cotton","95"]]' }, { composition: 'composition_total' }],
    [{ composition: '[["cotton","99,5"]]' }, { composition: 'percent_format' }],
    [
      { widthCm: '29', densityGsm: 'важка' },
      { widthCm: 'width_range', densityGsm: 'density_range' },
    ],
    [{ pattern: 'zebra' }, { pattern: 'pattern_unknown' }],
    [{ careEn: 'Wash' }, { careUk: 'care_uk_required' }],
    [{ extra: JSON.stringify([{ ...ROW, labelUk: ' ' }]) }, { extra: 'extra_invalid' }],
    [
      { extra: JSON.stringify([{ ...ROW, valueUk: '', valueEn: 'plain' }]) },
      { extra: 'extra_invalid' },
    ],
    [{ samplePrice: '0' }, { samplePrice: 'sample_price' }],
    [{ samplePrice: 'сто' }, { samplePrice: 'sample_price' }],
  ])('refuses the details %j', async (fields, errors) => {
    const sent = stubApi(saved);
    expect((await saveProduct({}, form({ ...OLD, ...fields }))).errors).toEqual(errors);
    expect(sent).toEqual([]);
  });

  it('asks before a product without a photo or stock goes on sale, once', async () => {
    const sent = stubApi(saved);
    const onSale = { ...OLD, status: 'active' };
    expect(await saveProduct({}, form(onSale))).toMatchObject({
      missing: ['photo', 'stock'],
      typed: { status: 'active' },
    });
    expect(sent).toEqual([]);
    expect(await saveProduct({}, form({ ...onSale, confirmed: 'yes' }))).toEqual({ saved: true });
    // Already on sale: nothing to ask.
    stubApi(saved, { ...PRODUCT, status: 'active' });
    expect(await saveProduct({}, form(onSale))).toEqual({ saved: true });
  });

  it("never saves over a colleague's change without saying so", async () => {
    stubApi(refusal(409, 'stale_version'));
    expect(await saveProduct({}, form(OLD))).toMatchObject({
      problem: 'stale_version',
      typed: { nameUk: 'Льон' },
    });
    expect(refresh).toHaveBeenCalledOnce();
    // A refused delete leaves the page as it is, or the form would pass the new version off as seen.
    refresh.mockClear();
    expect(await deleteProduct({}, form(OLD))).toEqual({ problem: 'stale_version' });
    expect(refresh).not.toHaveBeenCalled();
  });

  it('deletes the version the page showed, then goes back to the list', async () => {
    const sent = stubApi(() => new Response(null, { status: 204 }));
    await expect(deleteProduct({}, form(OLD))).rejects.toThrow('redirect /products?done=deleted');
    expect(sent).toEqual([{ call: `DELETE /admin/products/${id(1)}?version=3`, body: undefined }]);
  });
});

it.each([
  [1, 'Чекає 1 людина'],
  [2, 'Чекають 2 людини'],
  [25, 'Чекають 25 людей'],
])('says that %i wait for a sold-out variant (#751)', (waiting, words) => {
  const variants = [{ ...VARIANT, waiting }];
  const children = createElement(ProductVariants, { product: { ...PRODUCT, variants } });
  const props = { locale: 'uk' as const, messages, children };
  const shown = renderToStaticMarkup(createElement(NextIntlClientProvider, props));
  expect(shown).toContain(words);
});
