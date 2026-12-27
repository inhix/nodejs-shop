import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as Umami from './umami';

const SITE = '0193b6d0-0000-4000-8000-000000000001';
const visitor = (extra: Record<string, string> = {}) =>
  new Headers({
    'user-agent': 'Browser/1',
    'x-forwarded-for': '203.0.113.9, 198.51.100.7',
    cookie: '__Host-session=secret',
    ...extra,
  });

const fetchMock = vi.fn<typeof fetch>();
const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
let umami: typeof Umami;

async function start(settings: Record<string, string>): Promise<void> {
  vi.stubEnv('API_URL', 'http://api.test');
  vi.stubEnv('STOREFRONT_URL', 'https://shop.example');
  vi.stubEnv('ASSETS_BASE_URL', 'https://media.example/shop-media');
  for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
  // The config is parsed once per module.
  vi.resetModules();
  umami = await import('./umami');
}

/** What the last count sent to Umami. */
function sent(): unknown {
  const body = fetchMock.mock.lastCall?.[1]?.body;
  return typeof body === 'string' ? JSON.parse(body) : undefined;
}

beforeEach(async () => {
  fetchMock.mockReset().mockImplementation(() => Promise.resolve(new Response('{}')));
  warn.mockClear();
  vi.stubGlobal('fetch', fetchMock);
  await start({ ANALYTICS_URL: 'http://umami.test/', ANALYTICS_SITE_ID: SITE });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('counting with Umami (#676)', () => {
  it('sends a page with nothing but the site, its address and what Umami tells visitors by', async () => {
    await umami.sendPage({ kind: 'page', path: '/en/catalog/linen' }, visitor());
    expect(fetchMock.mock.lastCall?.[0]).toBe('http://umami.test/api/send');
    expect(fetchMock.mock.lastCall?.[1]?.headers).toEqual({
      'content-type': 'application/json',
      'user-agent': 'Browser/1',
    });
    // The last address is the proxy's word; the first the visitor could have written.
    expect(sent()).toEqual({
      type: 'event',
      payload: {
        website: SITE,
        hostname: 'shop.example',
        url: '/en/catalog/linen',
        userAgent: 'Browser/1',
        ip: '198.51.100.7',
      },
    });
  });

  it('keeps where a visit came from: the site and the marks of the link', async () => {
    await umami.sendPage(
      {
        kind: 'page',
        path: '/',
        referrer: 'https://social.example/olena?id=1',
        campaign: { utm_source: 'social', utm_campaign: 'льон & шовк' },
      },
      visitor(),
    );
    expect(sent()).toMatchObject({
      payload: {
        url: `/?${new URLSearchParams({ utm_source: 'social', utm_campaign: 'льон & шовк' }).toString()}`,
        referrer: 'https://social.example/',
      },
    });
  });

  it('does not take the bank or a mailbox for what brought the visitor', async () => {
    await umami.sendPage(
      {
        kind: 'page',
        path: '/orders/0193b6d0-0000-7000-8000-000000000001',
        referrer: 'https://bank.example/',
      },
      visitor(),
    );
    const { payload } = sent() as { payload: Record<string, unknown> };
    expect(payload.url).toBe('/orders');
    expect(payload).not.toHaveProperty('referrer');
  });

  it('names a step in Ukrainian', async () => {
    await umami.sendStep('order', visitor());
    expect(sent()).toMatchObject({ payload: { url: '/orders', name: 'Замовили' } });
  });

  it('counts nothing for an unknown page, or without a browser', async () => {
    await umami.sendPage({ kind: 'page', path: '/nothing' }, visitor());
    await umami.sendStep('cart', visitor({ 'user-agent': '' }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('leaves out an address that is none', async () => {
    await umami.sendStep('cart', visitor({ 'x-forwarded-for': '203.0.113.9, unknown' }));
    expect((sent() as { payload: object }).payload).not.toHaveProperty('ip');
  });

  it('only warns, once a minute, when Umami is down or refuses', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    await umami.sendStep('cart', visitor());
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 400 }));
    await umami.sendStep('cart', visitor());
    expect(warn.mock.calls).toEqual([['Umami did not take a visit (ANALYTICS_URL): TypeError']]);
  });

  it('drops counts while too many wait for an answer, then counts again', async () => {
    const answers: ((response: Response) => void)[] = [];
    fetchMock.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
    const counts = Array.from({ length: 60 }, () => umami.sendStep('cart', visitor()));
    expect(fetchMock).toHaveBeenCalledTimes(50);
    for (const answer of answers) answer(new Response('{}'));
    await Promise.all(counts);
    fetchMock.mockImplementation(() => Promise.resolve(new Response('{}')));
    await umami.sendStep('cart', visitor());
    expect(fetchMock).toHaveBeenCalledTimes(51);
  });

  it('is off without the settings', async () => {
    await start({ ANALYTICS_URL: '', ANALYTICS_SITE_ID: '' });
    expect(umami.analyticsOn()).toBe(false);
    await umami.sendStep('cart', visitor());
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
