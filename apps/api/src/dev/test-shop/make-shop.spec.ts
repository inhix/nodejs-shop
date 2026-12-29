import {
  createCategoryRequestSchema,
  createProductRequestSchema,
  LOCALES,
  PATTERNS,
} from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import { seedOptions } from '../seed-shop.js';
import { DESIGN_ARTS, draw, GOODS_ARTS, PICTURE_SIZE } from './draw.js';
import type { Picture } from './draw.js';
import { makeShop } from './make-shop.js';

const TODAY = '2026-12-29';
const shop = makeShop({ count: 300, today: TODAY });
const requests = shop.products.map(({ request }) => request);
const variants = requests.flatMap((request) => request.variants);
const CATEGORY_ID = '0193b6d0-0000-7000-8000-000000000001';

describe('makeShop (#781)', () => {
  it('makes the same shop every time', () => {
    expect(makeShop({ count: 300, today: TODAY })).toEqual(shop);
  });

  it('makes only what the admin would accept, with every text', () => {
    for (const { request } of shop.categories)
      expect(createCategoryRequestSchema.safeParse(request).error).toBeUndefined();
    for (const request of requests) {
      const parsed = createProductRequestSchema.safeParse({ ...request, categoryId: CATEGORY_ID });
      expect(parsed.error, request.name.uk).toBeUndefined();
    }
    for (const { description, seoTitle, seoDescription } of [
      ...requests,
      ...shop.categories.map(({ request }) => request),
    ])
      for (const text of [description, seoTitle, seoDescription]) expect(text?.uk).toBeTruthy();
  });

  it('gives every product its own name and SKU, however many there are', () => {
    const many = makeShop({ count: 2000, today: TODAY }).products.map(({ request }) => request);
    expect(new Set(many.map(({ name }) => name.uk)).size).toBe(2000);
    const skus = many.flatMap((request) => request.variants.map(({ sku }) => sku));
    expect(new Set(skus).size).toBe(skus.length);
  });

  it('names repeated fabrics after a collection, not by number', () => {
    expect(requests.filter(({ name }) => /№ \d+$/.test(name.uk))).toEqual([]);
  });

  it('puts products in every category that has none below it, and in no other', () => {
    const parents = new Set(shop.categories.map(({ parent }) => parent));
    const lowest = shop.categories.map(({ request }) => request.slug);
    expect(new Set(shop.products.map(({ category }) => category))).toEqual(
      new Set(lowest.filter((slug) => !parents.has(slug))),
    );
  });

  it('has the cases a shop meets', () => {
    const languages = new Set(requests.map(({ name }) => Object.keys(name).join()));
    expect(languages).toEqual(new Set([LOCALES.join(), 'uk', 'uk,en']));
    expect(new Set(requests.map(({ status }) => status))).toEqual(
      new Set(['active', 'draft', 'archived']),
    );
    expect(Math.max(...requests.map(({ name }) => name.uk.length))).toBeGreaterThan(100);
    expect(new Set(variants.map(({ measure }) => measure))).toEqual(new Set(['length', 'piece']));
    expect(new Set(requests.map(({ details }) => details?.pattern ?? null))).toEqual(
      new Set([...PATTERNS, null]),
    );
    const soldOut = shop.products.filter(({ stock }) => stock.every((amount) => amount === 0));
    const partly = shop.products.filter(
      ({ stock }) => stock.includes(0) && stock.some((amount) => amount > 0),
    );
    expect(soldOut.length).toBeGreaterThan(20);
    expect(partly.length).toBeGreaterThan(10);
  });

  it('gives a photo of each colour to its variant, and none to every twelfth product', () => {
    expect(shop.products.filter(({ photos }) => photos.length === 0)).toHaveLength(25);
    for (const { request, photos } of shop.products)
      for (const { sku, alt, picture } of photos) {
        const variant = request.variants.find((candidate) => candidate.sku === sku);
        const colour = variant?.attributes.color;
        if (colour === undefined) continue;
        expect(alt.uk).toContain(colour);
        expect(picture.kind === 'fabric' ? picture.ground : picture.colour).toBe(
          variant?.swatchHex,
        );
      }
  });

  it('has sales that are on, planned and end today, each below the normal price', () => {
    const states = new Set<string>();
    for (const variant of variants) {
      if (variant.sale === null) continue;
      const { startsOn, endsOn, price } = variant.sale;
      states.add(TODAY < startsOn ? 'planned' : TODAY === endsOn ? 'last day' : 'active');
      const normal = variant.measure === 'length' ? variant.pricePerMetre : variant.price;
      expect(price.amount).toBeLessThan(normal.amount);
    }
    expect(states).toEqual(new Set(['active', 'planned', 'last day']));
  });
});

describe('seedOptions', () => {
  it.each([
    [[], { products: 300, photos: true, orders: true }],
    [['--products', '500'], { products: 500, photos: true, orders: true }],
    [['--', '--products=1', '--no-photos'], { products: 1, photos: false, orders: true }],
    [['--no-orders'], { products: 300, photos: true, orders: false }],
    [['--products', '0'], null],
    [['--products', '5001'], null],
    [['--products', 'many'], null],
    [['--everything'], null],
  ])('reads %j as %j', (argv, options) => {
    expect(seedOptions(argv)).toEqual(options);
  });
});

describe('draw', () => {
  it.each([
    ...DESIGN_ARTS.map((art): Picture => ({
      kind: 'fabric',
      art,
      ground: '#f7f5f0',
      ink: '#22304f',
    })),
    ...GOODS_ARTS.map((art): Picture => ({ kind: 'goods', art, colour: '#b3202c' })),
  ])('draws $kind $art', async (picture) => {
    const { default: sharp } = await import('sharp');
    const image = sharp(Buffer.from(draw(picture)));
    expect(await image.metadata()).toMatchObject({ width: PICTURE_SIZE, height: PICTURE_SIZE });
    // Something is on it: one flat colour has no spread at all.
    const { channels } = await image.stats();
    expect(Math.max(...channels.map(({ stdev }) => stdev))).toBeGreaterThan(3);
  });
});
