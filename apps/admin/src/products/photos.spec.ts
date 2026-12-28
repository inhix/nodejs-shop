import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { droppedIds, movedIds, pressedSchema, pressOf } from '../staff/list-order';
import { addPhoto, deletePhoto, movePhoto, savePhoto, startPhotoUpload } from './photo-actions';

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/cache', () => ({ refresh }));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined }),
}));

const id = (n: number) => `01937a5e-0000-7000-8000-00000000000${String(n)}`;
const AT = '2026-12-24T10:00:00.000Z';
const uah = (amount: number) => ({ amount, currency: 'UAH' });
const PRODUCT_ID = id(1);
const [A, B, C] = [id(2), id(3), id(4)] as const;
const key = (of: string) => `products/${PRODUCT_ID}/${of}.jpg`;
const photo = (of: string) => ({
  id: of,
  productId: PRODUCT_ID,
  variantId: null,
  key: key(of),
  url: `https://media.test/${of}.jpg`,
  copies: [],
  alt: null,
  sortOrder: 0,
  version: 1,
  createdAt: AT,
  updatedAt: AT,
});
const VARIANT = {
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
  stock: { onHand: 0, reserved: 0, available: 0, version: 1 },
  waiting: 0,
  sale: null,
  version: 1,
  createdAt: AT,
  updatedAt: AT,
};
const PRODUCT = {
  id: PRODUCT_ID,
  categoryId: id(9),
  slug: 'lon',
  name: { uk: 'Льон' },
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
  images: [photo(A), photo(B), photo(C)],
};

describe('putting a list in order', () => {
  it('one place at a time, not past the edge', () => {
    expect(movedIds([A, B, C], C, 'up')).toEqual([A, C, B]);
    expect(movedIds([A, B, C], A, 'down')).toEqual([B, A, C]);
    expect(movedIds([A, B, C], A, 'up')).toBeNull();
    expect(movedIds([A, B, C], C, 'down')).toBeNull();
    expect(movedIds([A, B], C, 'up')).toBeNull();
  });

  it('or to where it was dropped, unless that place is gone', () => {
    expect(droppedIds([A, B, C], { id: C, beforeId: A })).toEqual([C, A, B]);
    expect(droppedIds([A, B, C], { id: A, beforeId: null })).toEqual([B, C, A]);
    expect(droppedIds([A, B], { id: A, beforeId: C })).toBeNull();
    expect(pressedSchema.parse(pressOf({ id: A, beforeId: B }))).toEqual(['before', A, B]);
    expect(pressedSchema.parse(pressOf({ id: A, beforeId: null }))).toEqual(['last', A]);
  });
});

describe('the photo actions', () => {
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

  const moving = (move: string) => formOf({ productId: PRODUCT_ID, move });

  it('asks for an upload form, then adds the file that was sent', async () => {
    refuses(503, 'storage_unavailable');
    const start = await startPhotoUpload(PRODUCT_ID, 'image/jpeg');
    expect(start).toEqual({ problem: 'storage_unavailable' });
    expect(request().url).toBe(`http://api.test/admin/products/${PRODUCT_ID}/images/uploads`);

    answers(201, photo(A));
    await expect(addPhoto(PRODUCT_ID, key(A))).resolves.toBeNull();
    await expect(request().json()).resolves.toMatchObject({ key: key(A) });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('sends nothing for arguments that make no sense', async () => {
    await expect(startPhotoUpload(PRODUCT_ID, 'image/heic')).resolves.toEqual({
      problem: 'generic',
    });
    await expect(addPhoto(PRODUCT_ID, '../secret.jpg')).resolves.toBe('generic');
    await expect(movePhoto({}, moving('sideways:1'))).resolves.toEqual({ problem: 'generic' });
    expect(sent).not.toHaveBeenCalled();
  });

  it('saves the whole new order, worked out from the photos as they are now', async () => {
    sent.mockResolvedValueOnce(Response.json(PRODUCT));
    sent.mockResolvedValueOnce(Response.json({ items: [photo(C), photo(A), photo(B)] }));
    await expect(movePhoto({}, moving(`before:${C}:${A}`))).resolves.toEqual({
      moved: { place: 1, count: 3 },
    });
    expect([request().method, request().url]).toEqual([
      'PUT',
      `http://api.test/admin/products/${PRODUCT_ID}/images/order`,
    ]);
    await expect(request().json()).resolves.toEqual({ ids: [C, A, B] });
  });

  it.each([
    [`up:${A}`, { edge: true }],
    [`up:${id(8)}`, { problem: 'images_changed' }],
    [`last:${id(8)}`, { problem: 'images_changed' }],
    [`before:${A}:${id(8)}`, { problem: 'images_changed' }],
  ])('%s changes nothing, and says why', async (move, expected) => {
    answers(200, PRODUCT);
    await expect(movePhoto({}, moving(move))).resolves.toEqual(expected);
    expect(sent).toHaveBeenCalledOnce();
  });

  const describing = {
    id: A,
    version: '1',
    altUk: 'Синій льон',
    altEn: '',
    altRu: '',
    variantId: id(5),
  };

  it('saves the description and the variant; both can be emptied', async () => {
    answers(200, photo(A));
    await expect(savePhoto({}, formOf(describing))).resolves.toEqual({ saved: true });
    await expect(request().json()).resolves.toEqual({
      version: 1,
      alt: { uk: 'Синій льон' },
      variantId: id(5),
    });
    answers(200, photo(A));
    await savePhoto({}, formOf({ ...describing, altUk: '', variantId: '' }));
    await expect(request().json()).resolves.toEqual({ version: 1, alt: null, variantId: null });
  });

  it('refuses an English description alone, and keeps what was typed after a refusal', async () => {
    const english = formOf({ ...describing, altUk: '', altEn: 'Blue linen' });
    await expect(savePhoto({}, english)).resolves.toMatchObject({
      errors: { altUk: 'alt_uk_required' },
      typed: { altEn: 'Blue linen' },
    });
    expect(sent).not.toHaveBeenCalled();
    refuses(409, 'stale_version');
    await expect(savePhoto({}, formOf(describing))).resolves.toMatchObject({
      problem: 'stale_version',
      typed: { altUk: 'Синій льон' },
    });
  });

  it('deletes the photo of the version shown', async () => {
    sent.mockResolvedValue(new Response(null, { status: 204 }));
    await expect(deletePhoto({}, formOf({ id: A, version: '2' }))).resolves.toEqual({});
    expect(request().url).toBe(`http://api.test/admin/product-images/${A}?version=2`);
  });
});
