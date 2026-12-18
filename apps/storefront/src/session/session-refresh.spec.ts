import { NextRequest, NextResponse } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { refreshSession } from './session-refresh';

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
  };
  return Response.json({ ...user, session });
}

function request(cookies: Record<string, string>): NextRequest {
  const cookie = Object.entries(cookies)
    .map(([name, value]) => `${name}=${value}`)
    .join('; ');
  return new NextRequest('http://shop.test/catalog', {
    headers: { cookie, 'x-forwarded-for': '203.0.113.7' },
  });
}

/** Runs the refresh and returns the cookies it set, by name. */
async function refresh(cookies: Record<string, string>) {
  const response = NextResponse.next();
  await refreshSession(request(cookies), response, NOW);
  return Object.fromEntries(response.cookies.getAll().map((cookie) => [cookie.name, cookie]));
}

const attributes = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' };

describe('refreshSession (proxy)', () => {
  beforeEach(() => {
    vi.stubEnv('API_URL', 'http://api.test');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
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

  it('once due, moves both cookies to the expiry the API reports', async () => {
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
      value: seconds('2026-12-18T11:00:00.000Z'),
      ...attributes,
      maxAge: 7200,
    });
  });

  it.each([[{}], [{ '__Host-session-check': 'soon' }]])(
    'checks at once without a well-formed check cookie (%j)',
    async (check) => {
      const sent = stubApi(me({ expiresAt: '2027-01-17T10:00:00.000Z', absoluteExpiresAt: null }));

      const set = await refresh({ '__Host-session': TOKEN, ...check });

      expect(sent).toHaveLength(1);
      expect(set['__Host-session']).toMatchObject({ maxAge: 30 * 86_400 });
    },
  );

  it('stops checking a staff session capped at its absolute limit, and ends the cookie with it', async () => {
    const end = '2026-12-18T10:20:00.000Z';
    stubApi(me({ expiresAt: end, absoluteExpiresAt: end }));

    const set = await refresh({ '__Host-session': TOKEN });

    expect(set['__Host-session']).toMatchObject({ value: TOKEN, maxAge: 1200 });
    expect(set['__Host-session-check']).toMatchObject({ value: seconds(end), maxAge: 1200 });
  });

  it('clears both cookies when the API answers session_expired', async () => {
    stubApi(
      Response.json(
        {
          type: 'about:blank',
          title: 'Unauthorized',
          status: 401,
          code: 'session_expired',
          instance: '/me',
        },
        { status: 401, headers: { 'content-type': 'application/problem+json' } },
      ),
    );

    const set = await refresh({ '__Host-session': TOKEN });

    expect(set['__Host-session']).toMatchObject({ value: '', ...attributes, maxAge: 0 });
    expect(set['__Host-session-check']).toMatchObject({ value: '', ...attributes, maxAge: 0 });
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
});
