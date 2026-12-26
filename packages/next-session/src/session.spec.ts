import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearSession, dropExpiredSession, getSessionToken, setSession } from './session.js';

interface SetCall {
  name: string;
  value: string;
  options: Record<string, unknown>;
}

const jar = vi.hoisted(() => ({
  value: undefined as string | undefined,
  sets: [] as SetCall[],
  readOnly: false,
}));
vi.mock('next/headers.js', () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) =>
        name === '__Host-session' && jar.value !== undefined
          ? { name, value: jar.value }
          : undefined,
      set: (name: string, value: string, options: Record<string, unknown>) => {
        if (jar.readOnly) throw new Error('Cookies can only be modified in a Server Action');
        jar.sets.push({ name, value, options });
      },
    }),
}));

const TOKEN = 'a'.repeat(43);
const attributes = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' };

describe('session cookie', () => {
  afterEach(() => {
    jar.value = undefined;
    jar.sets = [];
    jar.readOnly = false;
  });

  it('sets __Host-session with Max-Age ending with the session, and when to check it again', async () => {
    await setSession(
      { token: TOKEN, expiresAt: '2026-12-31T00:00:00.000Z' },
      new Date('2026-12-30T00:00:00.000Z'),
    );

    // The API extends the session once half of it is left: check again at noon.
    const checkAt = [Date.parse('2026-12-30T12:00:00.000Z'), Date.parse('2026-12-31T00:00:00.000Z')]
      .map((ms) => String(ms / 1000))
      .join('.');
    expect(jar.sets).toEqual([
      { name: '__Host-session', value: TOKEN, options: { ...attributes, maxAge: 86_400 } },
      { name: '__Host-session-check', value: checkAt, options: { ...attributes, maxAge: 86_400 } },
      // Readable by the header's script (#314): only `1`, and gone with the session.
      {
        name: '__Host-signed-in',
        value: '1',
        options: { ...attributes, httpOnly: false, maxAge: 86_400 },
      },
    ]);
  });

  it('clears the cookies instead of setting an already expired session', async () => {
    await setSession(
      { token: TOKEN, expiresAt: '2026-12-31T00:00:00.000Z' },
      new Date('2026-12-31T00:00:00.000Z'),
    );

    expect(jar.sets).toEqual([
      { name: '__Host-session', value: '', options: { ...attributes, maxAge: 0 } },
      { name: '__Host-session-check', value: '', options: { ...attributes, maxAge: 0 } },
      {
        name: '__Host-signed-in',
        value: '',
        options: { ...attributes, httpOnly: false, maxAge: 0 },
      },
    ]);
  });

  it('refuses a token of another format without echoing it', async () => {
    await expect(
      setSession({ token: 'not-a-token', expiresAt: '2026-12-31T00:00:00.000Z' }),
    ).rejects.toThrow(/^The API returned a session token in an unexpected format$/);
    expect(jar.sets).toEqual([]);
  });

  it('clears with the same attributes, or browsers ignore it for a __Host- cookie', async () => {
    await clearSession();

    expect(jar.sets[0]?.options).toEqual({ ...attributes, maxAge: 0 });
  });

  it('reads a well-formed token', async () => {
    jar.value = TOKEN;

    expect(await getSessionToken()).toBe(TOKEN);
  });

  it.each([['short'], [`${'a'.repeat(42)}=`], [''], [`${TOKEN} `]])(
    'treats a malformed cookie (%j) as no session',
    async (value) => {
      jar.value = value;

      expect(await getSessionToken()).toBeUndefined();
    },
  );

  it('dropping an expired session clears the cookie where cookies are writable', async () => {
    await dropExpiredSession();

    expect(jar.sets[0]?.options).toEqual({ ...attributes, maxAge: 0 });
  });

  it('dropping an expired session during rendering, where cookies are read-only, does not throw', async () => {
    jar.readOnly = true;

    await expect(dropExpiredSession()).resolves.toBeUndefined();
  });
});
