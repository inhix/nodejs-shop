import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { addTextImage, startTextImageUpload } from './text-image-actions';

vi.mock('next/headers', () => ({
  cookies: () => Promise.resolve({ get: () => undefined }),
  headers: () => Promise.resolve(new Headers()),
}));

const ID = '019b5e6a-1111-7222-8333-444455556666';
const UPLOAD = `texts/${ID}.webp`;

describe('storing an image of a text (#636)', () => {
  const sent = vi.fn<(request: Request) => Promise<Response>>();
  const request = () => {
    const [last] = sent.mock.lastCall ?? [];
    if (last === undefined) throw new Error('Nothing was sent');
    return last;
  };
  const refuses = (status: number, problem: object) =>
    sent.mockResolvedValueOnce(
      Response.json(
        {
          type: 'about:blank',
          title: 'No',
          status,
          instance: '/',
          requestId: 'r',
          ...problem,
        },
        { status, headers: { 'content-type': 'application/problem+json' } },
      ),
    );

  beforeEach(() => {
    vi.stubEnv('API_URL', 'http://api.test');
    vi.stubGlobal('fetch', sent);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('asks for a form, then confirms the file with its size', async () => {
    const upload = {
      key: UPLOAD,
      url: 'https://media.test/',
      fields: { policy: 'x' },
      maxBytes: 1,
      expiresAt: '2026-12-27T12:00:00.000Z',
    };
    sent.mockResolvedValueOnce(Response.json(upload));
    await expect(startTextImageUpload('image/webp')).resolves.toEqual({ upload });
    expect(request().url).toBe('http://api.test/admin/text-images/uploads');

    const key = `texts/${ID}-1200x800.webp`;
    sent.mockResolvedValueOnce(
      Response.json({ key, url: 'https://media.test/x' }, { status: 201 }),
    );
    const image = { key: UPLOAD, width: 1200, height: 800 };
    await expect(addTextImage(image)).resolves.toEqual({ key });
    await expect(request().json()).resolves.toEqual(image);
  });

  it('says why the API refused', async () => {
    refuses(503, { code: 'storage_unavailable' });
    await expect(startTextImageUpload('image/webp')).resolves.toEqual({
      problem: 'storage_unavailable',
    });
    const errors = [{ in: 'body', pointer: '/key', code: 'not_an_image', detail: 'No' }];
    refuses(400, { code: 'validation_error', errors });
    await expect(addTextImage({ key: UPLOAD, width: 1, height: 1 })).resolves.toEqual({
      problem: 'not_an_image',
    });
  });

  it('sends nothing for arguments that make no sense', async () => {
    await expect(startTextImageUpload('image/heic')).resolves.toEqual({ problem: 'generic' });
    await expect(addTextImage({ key: '../x.jpg', width: 1, height: 1 })).resolves.toEqual({
      problem: 'generic',
    });
    expect(sent).not.toHaveBeenCalled();
  });
});
