import { NextRequest, NextResponse } from 'next/server.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { refreshSession } from './session-refresh.js';

const TOKEN = 'a'.repeat(43);
const NOW = new Date('2026-12-18T10:00:00.000Z');
const seconds = (iso: string) => String(Date.parse(iso) / 1000);

interface Sent {
  url: string;
  authorization: string | null;
  forwardedFor: string | null;
}

/** Stubs the global fetch with one answer (or a network error); records what was sent. */
function stubApi(answer: Response | Error): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal('fetch', (request: Request) => {
    sent.push({
      url: request.url,
      authorization: request.headers.get('authorization'),
      forwardedFor: request.headers.get('x-forwarded-for'),
    });
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  });
  return sent;
}

function me(session: { expiresAt: string; absoluteExpiresAt: string | null }): Response {
  const user = {
    id: '01937a5e-0000-7000-8000-000000000001',
    email: 'john.doe@example.com',
    firstName: 'John',
    lastName: 'Doe',
    role: 'customer',
    locale: 'uk',
    emailVerified: true,
    paternalName: null,
    phone: null,
  };
  return Response.json({ ...user, session });
}

function request(cookies: Record<string, string>, method: string): NextRequest {
  const cookie = Object.entries(cookies)
    .map(([name, value]) => `${name}=${value}`)
    .join('; ');
  return new NextRequest('http://shop.test/catalog', {
    method,
    headers: { cookie, 'x-forwarded-for': '203.0.113.7' },
  });
}

/** Runs the refresh and returns the response it changed. */
async function refreshResponse(cookies: Record<string, string>, method = 'GET') {
  const response = NextResponse.next();
  await refreshSession(request(cookies, method), response, 'http://api.test', NOW);
  return response;
}

/** Runs the refresh and returns the cookies it set, by name. */
async function refresh(cookies: Record<string, string>) {
  const response = await refreshResponse(cookies);
  return Object.fromEntries(response.cookies.getAll().map((cookie) => [cookie.name, cookie]));
}

const expiredProblem = () =>
  Response.json(
    {
      type: 'about:blank',
      title: 'Unauthorized',
      status: 401,
      code: 'session_expired',
      instance: '/me',
    },
    { status: 401, headers: { 'content-type': 'application/problem+json' } },
  );

const attributes = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' };

describe('refreshSession (proxy)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('does nothing for a guest', async () => {
    const sent = stubApi(new Error('not called'));

    expect(await refresh({})).toEqual({});
    expect(sent).toEqual([]);
  });

  it('does not call the API before the check is due', async () => {
    const sent = stubApi(new Error('not called'));

    const set = await refresh({
      '__Host-session': TOKEN,
      '__Host-session-check': seconds('2026-12-18T10:00:01.000Z'),
    });

    expect(set).toEqual({});
    expect(sent).toEqual([]);
  });

  it('once due, moves the cookies to the expiry the API reports, and checks once more in a minute', async () => {
    const sent = stubApi(me({ expiresAt: '2026-12-18T12:00:00.000Z', absoluteExpiresAt: null }));

    const set = await refresh({
      '__Host-session': TOKEN,
      '__Host-session-check': seconds('2026-12-18T10:00:00.000Z'),
    });

    expect(sent).toEqual([
      {
        url: 'http://api.test/me',
        authorization: `Bearer ${TOKEN}`,
        forwardedFor: '203.0.113.7',
      },
    ]);
    expect(set['__Host-session']).toMatchObject({ value: TOKEN, ...attributes, maxAge: 7200 });
    expect(set['__Host-session-check']).toMatchObject({
      value: `${seconds('2026-12-18T10:01:00.000Z')}.${seconds('2026-12-18T12:00:00.000Z')}`,
      ...attributes,
      maxAge: 7200,
    });
    expect(set['__Host-signed-in']).toMatchObject({ value: '1', httpOnly: false, maxAge: 7200 });
  });

  it('writes only when to check next while the expiry has not moved (#427 O8)', async () => {
    const end = '2026-12-18T12:00:00.000Z';
    stubApi(me({ expiresAt: end, absoluteExpiresAt: null }));

    const set = await refresh({
      '__Host-session': TOKEN,
      '__Host-session-check': `${seconds('2026-12-18T10:00:00.000Z')}.${seconds(end)}`,
    });

    expect(Object.keys(set)).toEqual(['__Host-session-check']);
    expect(set['__Host-session-check']).toMatchObject({
      value: `${seconds('2026-12-18T11:00:00.000Z')}.${seconds(end)}`,
      ...attributes,
      maxAge: 7200,
    });
  });

  it('moves the cookies again when the expiry has moved since they were written', async () => {
    stubApi(me({ expiresAt: '2026-12-18T12:00:00.000Z', absoluteExpiresAt: null }));

    const set = await refresh({
      '__Host-session': TOKEN,
      '__Host-session-check': `${seconds('2026-12-18T10:00:00.000Z')}.${seconds('2026-12-18T11:00:00.000Z')}`,
    });

    expect(set['__Host-session']).toMatchObject({ value: TOKEN, maxAge: 7200 });
  });

  // The check of one tab answers after the other tab's sign-out, so its response puts the ended
  // session's cookies back. Nothing on the server can prevent that; a minute later they go.
  it('removes a minute later the cookies it put back after a sign-out elsewhere (#427 O8)', async () => {
    stubApi(me({ expiresAt: '2027-01-17T10:00:00.000Z', absoluteExpiresAt: null }));
    const restored = await refresh({ '__Host-session': TOKEN });
    const browser = Object.fromEntries(
      Object.entries(restored).map(([name, { value }]) => [name, value]),
    );
    const at = async (time: string) => {
      const response = NextResponse.next();
      await refreshSession(request(browser, 'GET'), response, 'http://api.test', new Date(time));
      return Object.fromEntries(response.cookies.getAll().map(({ name, value }) => [name, value]));
    };
    const sent = stubApi(expiredProblem());

    expect(await at('2026-12-18T10:00:59.000Z')).toEqual({});
    expect(sent).toEqual([]);
    expect(await at('2026-12-18T10:01:00.000Z')).toEqual({
      '__Host-session': '',
      '__Host-session-check': '',
      '__Host-signed-in': '',
    });
  });

  it.each([
    [{}],
    [{ '__Host-session-check': 'soon' }],
    [{ '__Host-session-check': '9999999999.' }],
    [{ '__Host-session-check': '9999999999.1.1' }],
  ])('checks at once without a well-formed check cookie (%j)', async (check) => {
    const sent = stubApi(me({ expiresAt: '2027-01-17T10:00:00.000Z', absoluteExpiresAt: null }));

    const set = await refresh({ '__Host-session': TOKEN, ...check });

    expect(sent).toHaveLength(1);
    expect(set['__Host-session']).toMatchObject({ maxAge: 30 * 86_400 });
  });

  it('stops checking a staff session capped at its absolute limit, and ends the cookie with it', async () => {
    const end = '2026-12-18T10:20:00.000Z';
    const answer = { expiresAt: end, absoluteExpiresAt: end };
    stubApi(me(answer));
    const first = await refresh({ '__Host-session': TOKEN });
    stubApi(me(answer));
    const second = await refresh({
      '__Host-session': TOKEN,
      '__Host-session-check': `${seconds('2026-12-18T10:00:00.000Z')}.${seconds(end)}`,
    });

    expect(first['__Host-session']).toMatchObject({ value: TOKEN, maxAge: 1200 });
    expect(second['__Host-session-check']).toMatchObject({
      value: `${seconds(end)}.${seconds(end)}`,
      maxAge: 1200,
    });
  });

  it('clears the cookies and the signed-in hint when the API answers session_expired', async () => {
    stubApi(expiredProblem());

    const set = await refresh({ '__Host-session': TOKEN });

    expect(set['__Host-session']).toMatchObject({ value: '', ...attributes, maxAge: 0 });
    expect(set['__Host-session-check']).toMatchObject({ value: '', ...attributes, maxAge: 0 });
    // The header must stop saying "signed in" with the session (#314).
    expect(set['__Host-signed-in']).toMatchObject({ value: '', httpOnly: false, maxAge: 0 });
  });

  it.each([
    ['unreachable', new TypeError('fetch failed')],
    ['failing', new Response(null, { status: 503 })],
  ])('keeps the session cookie and checks a minute later when the API is %s', async (_, answer) => {
    stubApi(answer);

    const set = await refresh({ '__Host-session': TOKEN });

    expect(set['__Host-session']).toBeUndefined();
    expect(set['__Host-session-check']).toMatchObject({
      value: seconds('2026-12-18T10:01:00.000Z'),
      ...attributes,
      maxAge: 60,
    });
  });

  it('waits two seconds for an API that never answers, then shows the page (TO14 of #427)', async () => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const limit = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => timeout(10));
    vi.stubGlobal(
      'fetch',
      (request: Request) =>
        new Promise((_, reject) => {
          request.signal.addEventListener('abort', () => {
            reject(new DOMException('Timed out', 'TimeoutError'));
          });
        }),
    );

    const set = await refresh({ '__Host-session': TOKEN });

    expect(limit).toHaveBeenCalledExactlyOnceWith(2000);
    expect(set['__Host-session']).toBeUndefined();
    expect(set['__Host-session-check']).toMatchObject({ maxAge: 60 });
  });

  // A response that writes the cookie carries the token (or ends the session): a shared cache
  // that stored it would hand that session to the next visitor.
  it.each([
    [
      'moves the cookies',
      () => me({ expiresAt: '2026-12-18T12:00:00.000Z', absoluteExpiresAt: null }),
    ],
    ['clears the cookies', expiredProblem],
    ['checks later', () => new Response(null, { status: 503 })],
  ])('keeps every shared cache off a response that %s', async (_, answer) => {
    stubApi(answer());

    const response = await refreshResponse({ '__Host-session': TOKEN });

    expect(response.cookies.getAll()).not.toEqual([]);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
  });

  it('leaves caching alone when it writes nothing', async () => {
    stubApi(new Error('not called'));

    const guest = await refreshResponse({});
    const notDue = await refreshResponse({
      '__Host-session': TOKEN,
      '__Host-session-check': seconds('2026-12-18T10:00:01.000Z'),
    });

    expect(guest.headers.get('cache-control')).toBeNull();
    expect(notDue.headers.get('cache-control')).toBeNull();
  });

  it('checks a HEAD request like a GET', async () => {
    const sent = stubApi(me({ expiresAt: '2026-12-18T12:00:00.000Z', absoluteExpiresAt: null }));

    const response = await refreshResponse({ '__Host-session': TOKEN }, 'HEAD');

    expect(sent).toHaveLength(1);
    expect(response.cookies.get('__Host-session')).toMatchObject({ value: TOKEN });
  });

  // A server action may sign in or out and write the cookie itself; re-setting the token this
  // request started with could overwrite that write.
  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])(
    'never checks or writes cookies on %s, even when the check is due',
    async (method) => {
      const sent = stubApi(new Error('not called'));

      const response = await refreshResponse({ '__Host-session': TOKEN }, method);

      expect(sent).toEqual([]);
      expect(response.cookies.getAll()).toEqual([]);
      expect(response.headers.get('cache-control')).toBeNull();
    },
  );
});
