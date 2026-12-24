import type { AdminOrder } from '@shop/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import messages from '../../messages/uk.json';
import { changeCodBlock } from './cod-block-actions';
import { codBlockRefusalOf } from './cod-block-state';
import { shown } from './order-example';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/cache', () => ({ refresh }));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined }),
}));

const ID = '01937a5e-0000-7000-8000-000000000009';
const words = messages.CodBlock;

function stubApi(answer: () => Response | Promise<Response>) {
  const sent: { call: string; body: unknown }[] = [];
  vi.stubGlobal('fetch', async (request: Request) => {
    const text = await request.text();
    sent.push({
      call: `${request.method} ${new URL(request.url).pathname}`,
      body: text === '' ? null : (JSON.parse(text) as unknown),
    });
    return answer();
  });
  return sent;
}

function run(fields: Record<string, string>) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return changeCodBlock({}, form);
}

describe('changeCodBlock', () => {
  beforeEach(() => {
    vi.stubEnv('API_URL', 'http://api.test');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    refresh.mockClear();
  });

  it('blocks the phone with the reason and loads the page again', async () => {
    const sent = stubApi(() => Response.json({}, { status: 201 }));

    const state = await run({ phone: '+380501234567', blockReason: ' Не забирає посилки ' });

    expect(state).toEqual({ action: 'block', result: 'done' });
    expect(sent).toEqual([
      {
        call: 'POST /admin/cod-blocks',
        body: { phone: '+380501234567', reason: 'Не забирає посилки' },
      },
    ]);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('sends nothing without a real reason, and keeps what was typed', async () => {
    const sent = stubApi(() => Response.json({}));

    const state = await run({ phone: '+380501234567', blockReason: 'ні' });

    expect(state).toEqual({ action: 'block', invalid: true, typed: 'ні' });
    expect(sent).toEqual([]);
  });

  it('says a colleague blocked it first, and loads the page again', async () => {
    const problem = { type: 'about:blank', title: 'x', status: 409, instance: '/x' };
    stubApi(() => Response.json({ ...problem, code: 'cod_block_exists' }, { status: 409 }));

    const state = await run({ phone: '+380501234567', blockReason: 'Не забирає' });

    expect(state).toEqual({ action: 'block', result: 'cod_block_exists', typed: 'Не забирає' });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('lifts a block by its ID, and nothing else', async () => {
    const sent = stubApi(() => Response.json({}));

    expect(await run({ blockId: ID })).toEqual({ action: 'lift', result: 'done' });
    expect(await run({ blockId: '../orders' })).toEqual({ action: 'lift', result: 'generic' });

    expect(sent).toEqual([{ call: `DELETE /admin/cod-blocks/${ID}`, body: null }]);
  });

  it('loads the page again when the answer was lost', async () => {
    stubApi(() => Promise.reject(new TypeError('fetch failed')));

    expect(await run({ blockId: ID })).toEqual({ action: 'lift', result: 'unavailable' });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('knows every refusal it has words for, and calls the rest generic', () => {
    for (const code of Object.keys(words.refusals)) expect(codBlockRefusalOf(code)).toBe(code);
    expect(codBlockRefusalOf('something_new')).toBe('generic');
  });
});

describe('cash on delivery in the customer section', () => {
  const block = (target: 'phone' | 'account'): AdminOrder['codBlocks'][number] => ({
    id: ID,
    target,
    reason: 'Двічі не забрав посилку',
    createdAt: '2026-12-23T22:40:00.000Z',
    createdByName: 'Тестова Марія',
  });

  it('offers to block the phone when nothing is blocked', () => {
    const page = shown();
    expect(page).toContain(words.block.button);
    expect(page).not.toContain(words.lift.phone);
  });

  it('says why, who and when, and offers only to unblock', () => {
    const page = shown({ codBlocked: true, codBlocks: [block('phone')] });
    expect(page).toContain(words.blocked.phone);
    expect(page).toContain('Причина: Двічі не забрав посилку');
    expect(page).toContain('Тестова Марія, 24.12.2026, 00:40');
    expect(page).toContain(words.lift.phone);
    expect(page).not.toContain(words.block.button);
  });

  it('can still block the phone when only the account is blocked', () => {
    const page = shown({ codBlocked: true, codBlocks: [block('account')] });
    expect(page).toContain(words.lift.account);
    expect(page).toContain(words.block.button);
  });
});
