import { getRedirectUrl, unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { config, proxy } from './proxy';

const TOKEN = 'a'.repeat(43);

beforeEach(() => {
  vi.stubEnv('API_URL', 'http://api.test');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function request(path: string, cookies: Record<string, string> = {}) {
  const cookie = Object.entries(cookies)
    .map(([name, value]) => `${name}=${value}`)
    .join('; ');
  return new NextRequest(`http://admin.test${path}`, { headers: { cookie } });
}

describe('proxy (staff pages)', () => {
  it('sends a request without a session to /login, with the page to come back to', async () => {
    const response = await proxy(request('/orders?status=paid'));
    expect(getRedirectUrl(response)).toBe('http://admin.test/login?next=%2Forders%3Fstatus%3Dpaid');
  });

  it('adds no next for the overview', async () => {
    expect(getRedirectUrl(await proxy(request('/')))).toBe('http://admin.test/login');
  });

  it('says the session ended when this browser had one', async () => {
    const response = await proxy(request('/orders', { '__Host-had-session': '1' }));
    expect(getRedirectUrl(response)).toBe('http://admin.test/login?next=%2Forders&expired=1');
  });

  it('treats a malformed session cookie as none', async () => {
    const response = await proxy(request('/orders', { '__Host-session': 'not-a-token' }));
    expect(getRedirectUrl(response)).toBe('http://admin.test/login?next=%2Forders');
  });

  it('lets the login and no-access pages through without a session', async () => {
    for (const path of ['/login', '/login?next=%2Forders', '/no-access']) {
      expect(getRedirectUrl(await proxy(request(path)))).toBeNull();
    }
  });

  it('lets a request with a session through, without calling the API before the check is due', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const checkAt = String(Math.floor(Date.now() / 1000) + 3600);

    const response = await proxy(
      request('/orders', { '__Host-session': TOKEN, '__Host-session-check': checkAt }),
    );

    expect(getRedirectUrl(response)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('lets pages show stored images and send files to storage, and nothing else (#444)', async () => {
    const response = await proxy(request('/login'));
    const policy = response.headers.get('content-security-policy') ?? '';
    expect(policy).toContain("img-src 'self' blob: data: https://media.test;");
    expect(policy).toContain("connect-src 'self' https://media.test;");
    expect(policy).toContain("script-src 'self' 'unsafe-inline';");
  });

  it('refreshes a due session cookie', async () => {
    const expiresAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    const user = {
      id: '01937a5e-0000-7000-8000-000000000001',
      email: 'john.doe@example.com',
      firstName: 'John',
      lastName: 'Doe',
      role: 'staff',
      locale: 'uk',
      emailVerified: true,
      paternalName: null,
      phone: null,
    };
    vi.stubGlobal('fetch', () =>
      Promise.resolve(Response.json({ ...user, session: { expiresAt, absoluteExpiresAt: null } })),
    );

    const response = await proxy(request('/orders', { '__Host-session': TOKEN }));

    expect(response.cookies.get('__Host-session')?.maxAge).toBeGreaterThan(7190);
    expect(response.cookies.get('__Host-session-check')).toBeDefined();
  });

  it('runs for pages, but not for health checks, Next files or files with an extension', () => {
    const matches = (url: string) => unstable_doesMiddlewareMatch({ config, url });
    expect(matches('/')).toBe(true);
    expect(matches('/orders')).toBe(true);
    expect(matches('/health/live')).toBe(false);
    expect(matches('/_next/static/chunk.js')).toBe(false);
    expect(matches('/favicon.ico')).toBe(false);
  });
});
