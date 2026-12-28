import { MAX_SUPPORT_MESSAGE_LENGTH } from '@shop/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { sendMessage } from './send-message';

const { post } = vi.hoisted(() => ({ post: vi.fn() }));

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ cookies: vi.fn() }));
vi.mock('../api-client', () => ({ getApiClient: () => Promise.resolve({ POST: post }) }));

const TYPED = {
  name: 'Олена',
  email: 'Olena@Example.com',
  orderNumber: '',
  message: 'Добрий день!\r\nЧи є льон?',
  website: '',
  locale: 'uk',
};

function submit(change: Partial<typeof TYPED> = {}) {
  const form = new FormData();
  for (const [name, value] of Object.entries({ ...TYPED, ...change })) form.set(name, value);
  return sendMessage({ at: 0 }, form);
}

describe('sending a message from the contacts page (#695)', () => {
  beforeEach(() => {
    post.mockReset();
    post.mockResolvedValue({ response: new Response(null, { status: 204 }) });
  });

  it('sends what was typed, and nothing about an order when that field is empty', async () => {
    expect(await submit()).toMatchObject({ done: true });
    expect(post).toHaveBeenCalledExactlyOnceWith('/store/support-messages', {
      body: {
        name: 'Олена',
        email: 'olena@example.com',
        message: 'Добрий день!\nЧи є льон?',
        locale: 'uk',
      },
    });
  });

  it.each(['100123', ' 100 123 ', '№100123', '# 100123'])(
    'takes the order number as "%s"',
    async (orderNumber) => {
      await submit({ orderNumber });
      expect(post.mock.lastCall?.[1]).toMatchObject({ body: { orderNumber: 100_123 } });
    },
  );

  it('sends nothing for a bot, and does not let it know', async () => {
    expect(await submit({ website: 'https://spam.example' })).toMatchObject({ done: true });
    expect(post).not.toHaveBeenCalled();
  });

  it('shows what to correct, and keeps what was typed', async () => {
    const state = await submit({ name: ' ', email: 'olena', orderNumber: 'сто', message: '' });
    expect(Object.keys(state.fieldErrors ?? {}).sort()).toEqual([
      'email',
      'message',
      'name',
      'orderNumber',
    ]);
    expect(state.values).toMatchObject({ email: 'olena', orderNumber: 'сто' });
    expect(post).not.toHaveBeenCalled();
  });

  it('takes the longest message the field allows, counting a line break once', async () => {
    const line = `${'а'.repeat(99)}\r\n`;
    const message = line.repeat(MAX_SUPPORT_MESSAGE_LENGTH / 100 - 1) + 'а'.repeat(100);
    expect(await submit({ message })).toMatchObject({ done: true });
  });

  it('says how long to wait after too many messages', async () => {
    post.mockResolvedValue({
      error: {
        type: 'about:blank',
        title: 'Too many',
        status: 429,
        code: 'rate_limited',
        instance: '/store/support-messages',
      },
      response: new Response(null, { status: 429, headers: { 'retry-after': '1500' } }),
    });
    expect(await submit()).toMatchObject({
      formError: 'rate_limited',
      retryAfterMinutes: 25,
      values: { name: 'Олена' },
    });
  });

  it('keeps the message when the API does not answer', async () => {
    post.mockRejectedValue(new TypeError('fetch failed'));
    const state = await submit();
    expect(state.done).toBeUndefined();
    expect(state.formError).toBeDefined();
    expect(state.values).toMatchObject({ message: TYPED.message });
  });
});
