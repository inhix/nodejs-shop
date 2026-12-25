import { RECOVERY_CODE_COUNT } from '@shop/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { confirmSetup, enterCode, replaceRecoveryCodes, startSetup } from './actions';

const state = vi.hoisted(() => ({ sets: [] as { name: string; value: string }[] }));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () =>
    Promise.resolve({
      get: (name: string) =>
        name === '__Host-session' ? { name, value: 'a'.repeat(43) } : undefined,
      set: (name: string, value: string) => {
        state.sets.push({ name, value });
      },
    }),
}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`redirect to ${url}`);
  },
}));

const NEW_TOKEN = 'b'.repeat(43);
const CODES = Array.from({ length: RECOVERY_CODE_COUNT }, (_, index) => `CODE-${String(index)}`);

function session() {
  return {
    token: NEW_TOKEN,
    expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
    user: {
      id: '01937a5e-0000-7000-8000-000000000001',
      email: 'john.doe@example.com',
      firstName: 'John',
      lastName: 'Doe',
      role: 'staff',
      locale: 'uk',
      emailVerified: true,
      paternalName: null,
      phone: null,
    },
  };
}

function problem(status: number, code: string, more: object = {}, headers = {}): Response {
  const body = { type: 'about:blank', title: 'Refused', instance: '/me', status, code, ...more };
  return Response.json(body, { status, headers });
}

function fieldProblem(pointer: string, code: string): Response {
  return problem(400, 'validation_error', {
    errors: [{ in: 'body', pointer, code, detail: 'Refused.' }],
  });
}

/** Answers every API call with `answer`; returns what was sent. */
function stubApi(answer: () => Response | Promise<Response>) {
  const sent: { path: string; body: unknown }[] = [];
  vi.stubGlobal('fetch', async (request: Request) => {
    sent.push({ path: new URL(request.url).pathname, body: await request.json() });
    return answer();
  });
  return sent;
}

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

const keptToken = () => state.sets.find(({ name }) => name === '__Host-session')?.value;

describe('second factor actions', () => {
  beforeEach(() => {
    vi.stubEnv('API_URL', 'http://api.test');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    state.sets = [];
  });

  describe('entering the code at sign-in', () => {
    it('keeps the new session and goes to next', async () => {
      const sent = stubApi(() => Response.json(session()));
      const entered = enterCode(null, form({ code: ' 123 456 ', next: '/orders?view=all' }));
      await expect(entered).rejects.toThrow('redirect to /orders?view=all');
      expect(sent).toEqual([{ path: '/me/second-factor/verify', body: { code: '123 456' } }]);
      expect(keptToken()).toBe(NEW_TOKEN);
    });

    it('never goes to another site', async () => {
      stubApi(() => Response.json(session()));
      const entered = enterCode(null, form({ code: '123456', next: '//evil.example' }));
      await expect(entered).rejects.toThrow(/^redirect to \/$/);
    });

    it.each([
      ['a wrong code', () => fieldProblem('/code', 'incorrect_code'), { problem: 'incorrectCode' }],
      [
        'too many wrong codes, with the minutes to wait',
        () => problem(429, 'rate_limited', {}, { 'retry-after': '601' }),
        { problem: 'rateLimited', minutes: 11 },
      ],
      ['a busy database', () => problem(503, 'database_busy'), { problem: 'unavailable' }],
      ['anything else', () => problem(500, 'internal_error'), { problem: 'generic' }],
      [
        'no answer',
        () => Promise.reject(new TypeError('fetch failed')),
        { problem: 'unavailable' },
      ],
    ])('explains %s and keeps the session as it was', async (_case, answer, expected) => {
      stubApi(answer);
      expect(await enterCode(null, form({ code: '123456' }))).toEqual(expected);
      expect(state.sets).toEqual([]);
    });

    it('goes back to sign-in when the session has ended', async () => {
      stubApi(() => problem(401, 'session_expired'));
      await expect(enterCode(null, form({ code: '123456' }))).rejects.toThrow(
        'redirect to /login?expired=1',
      );
    });

    it.each([
      ['  ', 'codeMissing'],
      ['1'.repeat(41), 'incorrectCode'],
    ])('refuses %j before calling the API', async (code, expected) => {
      const sent = stubApi(() => Response.json(session()));
      expect(await enterCode(null, form({ code }))).toEqual({ problem: expected });
      expect(sent).toEqual([]);
    });
  });

  describe('setting it up', () => {
    it('returns the key to the page and puts it in no cookie', async () => {
      const setup = { secret: 'ABCD', uri: 'otpauth://totp/x?secret=ABCD' };
      const sent = stubApi(() => Response.json(setup));
      expect(await startSetup(form({ currentPassword: 'correct horse' }))).toEqual(setup);
      expect(sent).toEqual([
        { path: '/me/second-factor', body: { currentPassword: 'correct horse' } },
      ]);
      expect(state.sets).toEqual([]);
    });

    it('explains a missing or wrong password', async () => {
      const sent = stubApi(() => fieldProblem('/currentPassword', 'incorrect_password'));
      expect(await startSetup(form({ currentPassword: '' }))).toEqual({
        problem: 'passwordMissing',
      });
      expect(sent).toEqual([]);
      expect(await startSetup(form({ currentPassword: 'wrong' }))).toEqual({
        problem: 'incorrectPassword',
      });
    });

    it('keeps the new session, since the old one ended, and returns only the codes', async () => {
      stubApi(() => Response.json({ session: session(), recoveryCodes: CODES }));
      expect(await confirmSetup(form({ code: '123456' }))).toEqual(CODES);
      expect(keptToken()).toBe(NEW_TOKEN);
      expect(state.sets.some(({ value }) => value.includes('CODE'))).toBe(false);
    });

    it('says that it may be on when no answer came', async () => {
      stubApi(() => Promise.reject(new TypeError('fetch failed')));
      expect(await confirmSetup(form({ code: '123456' }))).toEqual({ problem: 'confirmLost' });
      stubApi(() => new Response('<html>Bad Gateway</html>', { status: 502 }));
      expect(await confirmSetup(form({ code: '123456' }))).toEqual({ problem: 'confirmLost' });
      stubApi(() => fieldProblem('/code', 'incorrect_code'));
      expect(await confirmSetup(form({ code: '123456' }))).toEqual({ problem: 'incorrectCode' });
    });

    it('says when the set-up was finished in another tab', async () => {
      stubApi(() => problem(409, 'second_factor_not_started'));
      expect(await confirmSetup(form({ code: '123456' }))).toEqual({ problem: 'notStarted' });
      expect(state.sets).toEqual([]);
    });
  });

  it('replaces the recovery codes for a code from the app', async () => {
    const sent = stubApi(() => Response.json({ recoveryCodes: CODES }));
    expect(await replaceRecoveryCodes(form({ code: '123456' }))).toEqual(CODES);
    expect(sent).toEqual([{ path: '/me/second-factor/recovery-codes', body: { code: '123456' } }]);
  });

  it('says that the old recovery codes may be gone when no answer came', async () => {
    stubApi(() => Promise.reject(new TypeError('fetch failed')));
    expect(await replaceRecoveryCodes(form({ code: '123456' }))).toEqual({
      problem: 'newCodesLost',
    });
  });
});
