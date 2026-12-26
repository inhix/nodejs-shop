import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  changePassword,
  enterStaffCode,
  signOutDevice,
  signOutOtherDevices,
  updateProfile,
} from './account-actions';

type Answer = { status: number; body?: unknown; headers?: Record<string, string> } | 'throw';

interface MockState {
  calls: { method: string; path: string; init: Record<string, unknown> | undefined }[];
  /** Per method and path; a list is answered in order, its last entry repeating. */
  answers: Map<string, Answer[]>;
  sessions: unknown[];
  refreshed: number;
}

const state = vi.hoisted((): MockState => ({
  calls: [],
  answers: new Map(),
  sessions: [],
  refreshed: 0,
}));

vi.mock('@shop/next-session/session', () => ({
  setSession: (session: unknown) => {
    state.sessions.push(session);
    return Promise.resolve();
  },
}));

vi.mock('next/cache', () => ({
  refresh: () => {
    state.refreshed += 1;
  },
}));

function answer(method: string, path: string, init?: Record<string, unknown>) {
  state.calls.push({ method, path, init });
  const queue = state.answers.get(`${method} ${path}`) ?? [{ status: 500, body: {} }];
  const next = (queue.length > 1 ? queue.shift() : queue[0]) ?? { status: 500 };
  if (next === 'throw') return Promise.reject(new TypeError('fetch failed'));
  const response = new Response(null, next);
  return Promise.resolve(
    next.status < 400 ? { data: next.body, response } : { error: next.body, response },
  );
}

vi.mock('../api-client', () => ({
  getApiClient: () =>
    Promise.resolve({
      GET: (path: string, init?: Record<string, unknown>) => answer('GET', path, init),
      POST: (path: string, init?: Record<string, unknown>) => answer('POST', path, init),
      PATCH: (path: string, init?: Record<string, unknown>) => answer('PATCH', path, init),
      DELETE: (path: string, init?: Record<string, unknown>) => answer('DELETE', path, init),
    }),
}));

const CURRENT = 'the old passphrase here';
const NEXT = 'a long and fresh passphrase';
const SESSION_TOKEN = 's'.repeat(43);
const IDLE = { at: 0 };
const PHONE = '0193b6d0-0000-7000-8000-000000000002';

const user = {
  id: '0193b6d0-0000-7000-8000-0000000000aa',
  email: 'olena@example.com',
  firstName: 'Олена',
  lastName: 'Коваль',
  role: 'customer',
  emailVerified: true,
  paternalName: null,
  phone: null,
  locale: 'uk',
};
const newSession = { token: SESSION_TOKEN, expiresAt: '2027-01-21T10:00:00.000Z', user };
const problem = (status: number, code: string, extra: object = {}) => ({
  type: 'about:blank',
  title: 'Refused',
  status,
  code,
  instance: '/me',
  ...extra,
});

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

afterEach(() => {
  state.calls = [];
  state.answers = new Map();
  state.sessions = [];
  state.refreshed = 0;
});

describe('enterStaffCode (#593)', () => {
  it('keeps the session that passed the second factor and shows the page again', async () => {
    state.answers.set('POST /me/second-factor/verify', [{ status: 200, body: newSession }]);

    expect(await enterStaffCode(IDLE, form({ code: '123456' }))).toMatchObject({ done: true });

    expect(state.calls[0]?.init).toEqual({ body: { code: '123456' } });
    expect(state.sessions).toEqual([{ ...newSession }]);
    expect(state.refreshed).toBe(1);
  });

  it('shows a wrong code at its field and keeps no session', async () => {
    const errors = [{ in: 'body', pointer: '/code', code: 'incorrect_code', detail: 'x' }];
    state.answers.set('POST /me/second-factor/verify', [
      { status: 400, body: problem(400, 'validation_error', { errors }) },
    ]);

    const result = await enterStaffCode(IDLE, form({ code: '000000' }));

    expect(result.fieldErrors).toEqual({ code: 'incorrect_code' });
    expect(state.sessions).toEqual([]);
    expect(state.refreshed).toBe(0);
  });

  it('asks for a code before calling the API', async () => {
    const result = await enterStaffCode(IDLE, form({ code: '' }));

    expect(result.fieldErrors).toHaveProperty('code');
    expect(state.calls).toEqual([]);
  });
});

describe('changePassword', () => {
  it('changes it and keeps the new session for this browser', async () => {
    state.answers.set('POST /me/password', [{ status: 200, body: newSession }]);

    const result = await changePassword(
      IDLE,
      form({ currentPassword: CURRENT, newPassword: NEXT }),
    );

    expect(result).toMatchObject({ done: true });
    expect(state.calls[0]?.init).toEqual({
      body: { currentPassword: CURRENT, newPassword: NEXT },
    });
    expect(state.sessions).toEqual([{ ...newSession }]);
  });

  it('shows a wrong current password at its field', async () => {
    state.answers.set('POST /me/password', [
      {
        status: 400,
        body: problem(400, 'validation_error', {
          errors: [
            { in: 'body', pointer: '/currentPassword', code: 'incorrect_password', detail: 'x' },
          ],
        }),
      },
    ]);

    const result = await changePassword(
      IDLE,
      form({ currentPassword: CURRENT, newPassword: NEXT }),
    );

    expect(result.fieldErrors).toEqual({ currentPassword: 'incorrect_password' });
    expect(state.sessions).toEqual([]);
  });

  it('checks the new password against the contract before calling the API', async () => {
    const result = await changePassword(
      IDLE,
      form({ currentPassword: CURRENT, newPassword: 'short' }),
    );

    expect(result.fieldErrors).toHaveProperty('newPassword');
    expect(state.calls).toEqual([]);
  });

  it('keeps no session from an answer of another shape', async () => {
    state.answers.set('POST /me/password', [{ status: 200, body: { token: 'nope' } }]);

    expect(
      await changePassword(IDLE, form({ currentPassword: CURRENT, newPassword: NEXT })),
    ).toMatchObject({ formError: 'unauthenticated' });
    expect(state.sessions).toEqual([]);
  });

  it('says so when the API is unreachable', async () => {
    state.answers.set('POST /me/password', ['throw']);

    expect(
      await changePassword(IDLE, form({ currentPassword: CURRENT, newPassword: NEXT })),
    ).toMatchObject({ formError: 'unavailable' });
  });
});

describe('signOutDevice', () => {
  it('ends the session and refreshes the list', async () => {
    state.answers.set('DELETE /me/sessions/{id}', [{ status: 204 }]);

    expect(await signOutDevice(IDLE, form({ sessionId: PHONE }))).toMatchObject({ done: true });
    expect(state.calls[0]?.init).toEqual({ params: { path: { id: PHONE } } });
    expect(state.refreshed).toBe(1);
  });

  it('counts a session already gone as signed out', async () => {
    state.answers.set('DELETE /me/sessions/{id}', [
      { status: 404, body: problem(404, 'not_found') },
    ]);

    expect(await signOutDevice(IDLE, form({ sessionId: PHONE }))).toMatchObject({ done: true });
  });

  it('passes other refusals on, and never calls with a malformed id', async () => {
    state.answers.set('DELETE /me/sessions/{id}', [
      { status: 429, body: problem(429, 'rate_limited') },
    ]);
    expect(await signOutDevice(IDLE, form({ sessionId: PHONE }))).toMatchObject({
      error: 'rate_limited',
    });

    state.calls = [];
    expect(await signOutDevice(IDLE, form({ sessionId: 'x' }))).toMatchObject({
      error: 'not_found',
    });
    expect(state.calls).toEqual([]);
  });
});

describe('the wait after too many requests (#432, Q12)', () => {
  const limited = (retryAfter: string) => ({
    status: 429,
    body: problem(429, 'rate_limited'),
    headers: { 'retry-after': retryAfter },
  });

  it.each([
    ['600', { retryAfterMinutes: 10 }],
    ['7200', { retryAfterHours: 2 }],
  ])('passes on what the API answered (%s s)', async (retryAfter, wait) => {
    state.answers.set('DELETE /me/sessions/{id}', [limited(retryAfter)]);
    state.answers.set('DELETE /me/sessions', [limited(retryAfter)]);

    const expected = { at: expect.any(Number) as number, error: 'rate_limited', ...wait };
    expect(await signOutDevice(IDLE, form({ sessionId: PHONE }))).toEqual(expected);
    expect(await signOutOtherDevices()).toEqual(expected);
  });
});

describe('signOutOtherDevices', () => {
  it('ends all the others with one call (#484 Y3)', async () => {
    state.answers.set('DELETE /me/sessions', [{ status: 204 }]);

    expect(await signOutOtherDevices()).toMatchObject({ done: true });
    expect(state.calls).toHaveLength(1);
    expect(state.refreshed).toBe(1);
  });

  it('says why when the API refused, and does not claim it worked', async () => {
    state.answers.set('DELETE /me/sessions', [
      { status: 401, body: problem(401, 'unauthenticated') },
    ]);

    const result = await signOutOtherDevices();
    expect(result).toMatchObject({ error: 'unauthenticated' });
    expect(result.done).toBeUndefined();
    expect(state.refreshed).toBe(0);
  });
});

describe('updateProfile (#400)', () => {
  const typed = {
    lastName: 'Коваль',
    firstName: 'Олена',
    paternalName: 'Іванівна',
    phone: '050 123 45 67',
  };

  it('saves the details and shows what the API stored', async () => {
    const saved = { ...user, paternalName: 'Іванівна', phone: '+380501234567' };
    state.answers.set('PATCH /me', [{ status: 200, body: saved }]);
    const result = await updateProfile(IDLE, form({ ...typed, email: 'other@example.com' }));
    // The email is not a field of this form, whatever was posted.
    expect(state.calls[0]?.init).toEqual({ body: typed });
    expect(result).toMatchObject({ done: true, values: { ...typed, phone: '+380501234567' } });
    expect(state.refreshed).toBe(1);
  });

  it('removes an emptied patronymic and phone, and shows them empty', async () => {
    state.answers.set('PATCH /me', [{ status: 200, body: user }]);
    const result = await updateProfile(IDLE, form({ ...typed, paternalName: ' ', phone: '' }));
    expect(state.calls[0]?.init).toMatchObject({ body: { paternalName: null, phone: null } });
    expect(result.values).toMatchObject({ paternalName: '', phone: '' });
  });

  it('refuses an empty name without calling the API, keeping what was typed', async () => {
    const result = await updateProfile(IDLE, form({ ...typed, firstName: ' ' }));
    expect(result.fieldErrors).toEqual({ firstName: 'too_small' });
    expect(result.values).toEqual({ ...typed, firstName: ' ' });
    expect(state.calls).toEqual([]);
  });

  it('shows a refused phone at its field, keeping what was typed', async () => {
    const errors = [{ in: 'body', pointer: '/phone', code: 'invalid_phone', detail: 'x' }];
    state.answers.set('PATCH /me', [
      { status: 400, body: problem(400, 'validation_error', { errors }) },
    ]);
    const result = await updateProfile(IDLE, form({ ...typed, phone: '044 123 45 67' }));
    expect(result.done).toBeUndefined();
    expect(result.fieldErrors).toEqual({ phone: 'invalid_phone' });
    expect(result.values?.phone).toBe('044 123 45 67');
    expect(state.refreshed).toBe(0);
  });

  it.each([
    ['an unreachable API', 'throw' as const, 'unavailable'],
    ['an ended session', { status: 401, body: problem(401, 'unauthenticated') }, 'unauthenticated'],
  ])('keeps what was typed after %s', async (_name, response, formError) => {
    state.answers.set('PATCH /me', [response]);
    expect(await updateProfile(IDLE, form(typed))).toMatchObject({ formError, values: typed });
  });
});
