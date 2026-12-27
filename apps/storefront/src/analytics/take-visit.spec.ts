import { beforeEach, describe, expect, it, vi } from 'vitest';

import { takeVisit } from './take-visit';

const state = vi.hoisted(() => ({
  on: true,
  sent: [] as unknown[],
  later: [] as (() => unknown)[],
}));

vi.mock('next/server', () => ({ after: (task: () => unknown) => state.later.push(task) }));
vi.mock('./umami', () => ({
  analyticsOn: () => state.on,
  sendPage: (page: unknown) => state.sent.push(page),
  sendStep: (step: unknown) => state.sent.push(step),
}));

beforeEach(() => {
  state.on = true;
  state.sent = [];
  state.later = [];
});

function visit(body: unknown, headers: Record<string, string> = {}): Request {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return new Request('https://shop.example/api/visits', {
    method: 'POST',
    headers: {
      host: 'shop.example',
      origin: 'https://shop.example',
      'content-length': String(Buffer.byteLength(text)),
      ...headers,
    },
    body: text,
  });
}

describe('POST /api/visits (#676)', () => {
  it('answers first and counts after', async () => {
    const page = { kind: 'page', path: '/catalog' };
    expect((await takeVisit(visit(page))).status).toBe(204);
    expect((await takeVisit(visit({ kind: 'step', step: 'product' }))).status).toBe(204);
    expect(state.sent).toEqual([]);
    for (const task of state.later) task();
    expect(state.sent).toEqual([page, 'product']);
  });

  it.each([
    ['another site', visit({ kind: 'page', path: '/' }, { origin: 'https://evil.example' }), 403],
    ['a long report', visit({ kind: 'page', path: '/' }, { 'content-length': '4001' }), 413],
    ['nonsense', visit('nonsense'), 400],
    ['an order the browser claims', visit({ kind: 'step', step: 'order' }), 400],
  ])('refuses %s', async (_what, request, status) => {
    expect((await takeVisit(request)).status).toBe(status);
    expect(state.later).toEqual([]);
  });

  it('does not exist while analytics is off', async () => {
    state.on = false;
    expect((await takeVisit(visit({ kind: 'page', path: '/' }))).status).toBe(404);
  });
});
