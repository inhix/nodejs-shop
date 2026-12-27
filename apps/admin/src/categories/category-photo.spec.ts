import type { AdminCategoryListItem } from '@shop/contracts';
import { MAX_IMAGE_BYTES } from '@shop/contracts';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import messages from '../../messages/uk.json';
import { fileProblem, sendFile, withoutHiddenData } from '../images/upload-file';
import { CategoryPhoto, photoToShow } from './category-photo';
import { removePhoto, setPhoto, startPhotoUpload } from './category-photo-actions';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/cache', () => ({ refresh }));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined }),
}));

const ID = '01937a5e-0000-7000-8000-000000000001';
const KEY = `categories/${ID}/01937a5e-0000-7000-8000-000000000002.jpg`;
const UPLOAD = {
  key: KEY,
  url: 'https://storage.test/shop-media',
  fields: { key: KEY, 'Content-Type': 'image/jpeg', Policy: 'signed' },
  maxBytes: MAX_IMAGE_BYTES,
  expiresAt: '2026-12-24T10:10:00.000Z',
};
const CATEGORY: AdminCategoryListItem = {
  id: ID,
  parentId: null,
  slug: 'linen',
  name: { uk: 'Льон' },
  description: null,
  seoTitle: null,
  seoDescription: null,
  sortOrder: 0,
  imageUrl: null,
  imageCopies: [],
  version: 3,
  productCount: 0,
  createdAt: '2026-12-24T10:00:00.000Z',
  updatedAt: '2026-12-24T10:00:00.000Z',
};

beforeEach(() => {
  vi.stubEnv('API_URL', 'http://api.test');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  refresh.mockClear();
});

describe('fileProblem', () => {
  it('takes the three types the shop shows, up to 10 MiB', () => {
    for (const type of ['image/jpeg', 'image/png', 'image/webp']) {
      expect(fileProblem({ type, size: MAX_IMAGE_BYTES })).toBeNull();
    }
    expect(fileProblem({ type: 'image/jpeg', size: MAX_IMAGE_BYTES + 1 })).toBe('too_large');
    expect(fileProblem({ type: 'image/heic', size: 10 })).toBe('wrong_type');
    // Browsers that do not know HEIC give no type at all.
    expect(fileProblem({ type: '', size: 10 })).toBe('wrong_type');
    expect(fileProblem({ type: 'image/jpeg', size: 0 })).toBe('empty');
  });
});

describe('withoutHiddenData', () => {
  const jpeg = (...bytes: number[]) =>
    new File([Uint8Array.from(bytes)], 'IMG_1.jpg', { type: 'image/jpeg' });

  it('removes it and keeps the photo, its name and its type', async () => {
    const picture = [0xff, 0xda, 0, 2, 1, 2, 3, 0xff, 0xd9];
    const comment = [0xff, 0xfe, 0, 4, 7, 7];
    const clean = await withoutHiddenData(jpeg(0xff, 0xd8, ...comment, ...picture));
    expect(clean).toMatchObject({ name: 'IMG_1.jpg', type: 'image/jpeg' });
    expect([...new Uint8Array((await clean?.arrayBuffer()) ?? [])]).toEqual([
      0xff,
      0xd8,
      ...picture,
    ]);
  });

  it('answers null for a damaged file and for one that cannot be read any more', async () => {
    expect(await withoutHiddenData(jpeg(1, 2, 3))).toBeNull();
    const gone = jpeg(0xff, 0xd8);
    vi.spyOn(gone, 'arrayBuffer').mockRejectedValue(new DOMException('gone', 'NotFoundError'));
    expect(await withoutHiddenData(gone)).toBeNull();
  });
});

describe('sendFile', () => {
  const file = new File(['photo'], 'IMG_1.jpg', { type: 'image/jpeg' });

  it("posts storage's fields first and the file last, without the staff session", async () => {
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(new Response(null, { status: 204 })),
    );
    vi.stubGlobal('fetch', fetch);

    expect(await sendFile(UPLOAD, file)).toBe(true);

    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe(UPLOAD.url);
    expect(init).toMatchObject({ method: 'POST' });
    expect(init?.credentials).toBeUndefined();
    expect([...(init?.body as FormData).keys()]).toEqual(['key', 'Content-Type', 'Policy', 'file']);
  });

  it('says when storage refused the file or was not reached', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(null, { status: 403 })));
    expect(await sendFile(UPLOAD, file)).toBe(false);
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('failed')));
    expect(await sendFile(UPLOAD, file)).toBe(false);
  });
});

describe('photo actions', () => {
  function stubApi(answer: () => Response) {
    const sent: string[] = [];
    vi.stubGlobal('fetch', async (request: Request) => {
      const { pathname, search } = new URL(request.url);
      sent.push(`${request.method} ${pathname}${search} ${await request.text()}`.trim());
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

  it('asks for a form for the file, then makes the file the photo', async () => {
    const forms = stubApi(() => Response.json(UPLOAD));
    expect(await startPhotoUpload(ID, 'image/jpeg')).toEqual({ upload: UPLOAD });
    expect(forms).toEqual([
      `POST /admin/categories/${ID}/image/uploads {"contentType":"image/jpeg"}`,
    ]);

    const saves = stubApi(() => Response.json({ ...CATEGORY, version: 4 }));
    expect(await setPhoto(ID, 3, KEY)).toBeNull();
    expect(saves).toEqual([
      `PUT /admin/categories/${ID}/image ${JSON.stringify({ version: 3, key: KEY })}`,
    ]);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('removes the photo of the version shown', async () => {
    const sent = stubApi(() => Response.json({ ...CATEGORY, version: 4 }));
    expect(await removePhoto(ID, 3)).toBeNull();
    expect(sent).toEqual([`DELETE /admin/categories/${ID}/image?version=3`]);
  });

  it('sends nothing for arguments that make no sense', async () => {
    const sent = stubApi(() => Response.json({}));
    expect(await startPhotoUpload(ID, 'image/heic')).toEqual({ problem: 'generic' });
    expect(await startPhotoUpload('x', 'image/jpeg')).toEqual({ problem: 'generic' });
    expect(await setPhoto(ID, 3, '../secret.jpg')).toBe('generic');
    expect(await removePhoto(ID, 0)).toBe('generic');
    expect(sent).toEqual([]);
  });

  it('explains refusals, a refused file by its own code', async () => {
    const errors = [{ in: 'body', pointer: '/key', code: 'not_an_image', detail: 'x' }];
    stubApi(refusal(400, 'validation_error', { errors }));
    expect(await setPhoto(ID, 3, KEY)).toBe('not_an_image');
    stubApi(refusal(409, 'stale_version'));
    expect(await setPhoto(ID, 3, KEY)).toBe('stale_version');
    stubApi(refusal(503, 'storage_unavailable'));
    expect(await startPhotoUpload(ID, 'image/png')).toEqual({ problem: 'storage_unavailable' });
  });
});

describe('CategoryPhoto', () => {
  const show = (category: AdminCategoryListItem) => {
    const children = createElement(CategoryPhoto, { category });
    const props = { locale: 'uk' as const, messages, timeZone: 'Europe/Kyiv', children };
    return renderToStaticMarkup(createElement(NextIntlClientProvider, props));
  };
  const words = messages.CategoryPhoto;

  it('says what customers see, and offers to remove only a photo that is there', () => {
    expect(show(CATEGORY)).toContain(words.none);
    expect(show(CATEGORY)).not.toContain(words.remove);
    const imageUrl = 'https://media.test/m/photo.jpg';
    const shown = show({ ...CATEGORY, imageUrl });
    expect(shown).toContain(`src="${imageUrl}"`);
    const copies = [{ width: 160, url: 'https://media.test/m/photo-160.webp' }];
    expect(photoToShow({ imageUrl, imageCopies: copies }, 'blob:new')).toEqual({
      url: 'blob:new',
      copies: [],
    });
    expect(show({ ...CATEGORY, imageUrl, imageCopies: copies })).toContain('photo-160.webp 160w');
    expect(shown).toContain(words.own);
    expect(shown).toContain(words.remove);
  });
});
