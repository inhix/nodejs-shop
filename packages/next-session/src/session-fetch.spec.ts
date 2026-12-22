import { afterEach, describe, expect, it, vi } from 'vitest';

import { sessionFetch } from './session-fetch.js';

const TOKEN = 'a'.repeat(43);

interface Sent {
  authorization: string | null;
  idempotencyKey: string | null;
  body: string;
}

function problem(status: number, code: string): Response {
  return new Response(
    JSON.stringify({ type: 'about:blank', title: 'Unauthorized', status, code, instance: '/me' }),
    { status, headers: { 'content-type': 'application/problem+json' } },
  );
}

/** Stubs the global fetch with the given answers, in order; records what was sent. */
function stubApi(...answers: Response[]): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal('fetch', async (request: Request) => {
    sent.push({
      authorization: request.headers.get('authorization'),
      idempotencyKey: request.headers.get('idempotency-key'),
      body: await request.text(),
    });
    return answers.shift() ?? new Response(null, { status: 500 });
  });
  return sent;
}

function checkout(): Request {
  return new Request('http://api.test/store/checkout', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': 'key-12345678' },
    body: '{"payment":"cod"}',
  });
}

describe('sessionFetch', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends the session as a bearer token', async () => {
    const sent = stubApi(new Response('{}'));

    const response = await sessionFetch(TOKEN, vi.fn())(checkout());

    expect(response.status).toBe(200);
    expect(sent).toEqual([
      {
        authorization: `Bearer ${TOKEN}`,
        idempotencyKey: 'key-12345678',
        body: '{"payment":"cod"}',
      },
    ]);
  });

  it('sends no Authorization header for a guest', async () => {
    const sent = stubApi(new Response('{}'));

    await sessionFetch(undefined, vi.fn())(checkout());

    expect(sent[0]?.authorization).toBeNull();
  });

  it('on session_expired drops the session and repeats the same request once as a guest', async () => {
    const sent = stubApi(problem(401, 'session_expired'), new Response('{"ok":true}'));
    const onExpired = vi.fn(() => Promise.resolve());

    const response = await sessionFetch(TOKEN, onExpired)(checkout());

    expect(onExpired).toHaveBeenCalledOnce();
    expect(sent).toEqual([
      {
        authorization: `Bearer ${TOKEN}`,
        idempotencyKey: 'key-12345678',
        body: '{"payment":"cod"}',
      },
      { authorization: null, idempotencyKey: 'key-12345678', body: '{"payment":"cod"}' },
    ]);
    expect(await response.json()).toEqual({ ok: true });
  });

  it('does not repeat a guest request that is refused again', async () => {
    const sent = stubApi(problem(401, 'session_expired'), problem(401, 'unauthenticated'));

    const response = await sessionFetch(TOKEN, () => Promise.resolve())(checkout());

    expect(sent).toHaveLength(2);
    expect(response.status).toBe(401);
  });

  it.each([
    ['another 401 code', () => problem(401, 'unauthenticated')],
    ['a 401 that is not Problem Details', () => new Response('<html>', { status: 401 })],
    ['a 403', () => problem(403, 'session_expired')],
  ])('passes %s through untouched and readable', async (_, answer) => {
    const sent = stubApi(answer());
    const onExpired = vi.fn();

    const response = await sessionFetch(TOKEN, onExpired)(checkout());

    expect(sent).toHaveLength(1);
    expect(onExpired).not.toHaveBeenCalled();
    expect(await response.text()).not.toBe('');
  });
});
