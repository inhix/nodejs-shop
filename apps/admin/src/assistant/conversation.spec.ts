import { assistantQuestionSchema } from '@shop/contracts';
import { describe, expect, it, vi } from 'vitest';

import { messagesFor, refusalOf } from './conversation';
import type { Exchange } from './conversation';
import { readAnswer } from './read-answer';

const said = (n: number, end: Exchange['end'] = 'complete'): Exchange => ({
  question: `Питання ${String(n)}`,
  answer: `Відповідь ${String(n)}`,
  end,
});

describe('what the helper is sent (#549)', () => {
  it('is the conversation and the question, without failed answers', () => {
    expect(messagesFor([said(1), said(2, 'unavailable')], 'А це?')).toEqual([
      { role: 'user', text: 'Питання 1' },
      { role: 'assistant', text: 'Відповідь 1' },
      { role: 'user', text: 'А це?' },
    ]);
  });

  it('keeps to what the API takes, however long the conversation', () => {
    const long = Array.from({ length: 20 }, (_, n) => said(n));
    const messages = messagesFor(long, 'А це?');
    expect(messages[0]?.text).toBe('Питання 15');
    expect(assistantQuestionSchema.safeParse({ page: '/orders', messages }).success).toBe(true);
  });

  it('says why a question was not taken', () => {
    expect([429, 401, 403, 503, 500].map(refusalOf)).toEqual([
      'limit',
      'signed_out',
      'signed_out',
      'unavailable',
      'unavailable',
    ]);
  });
});

describe('reading a streamed answer', () => {
  function stream(...chunks: (string | Uint8Array)[]): ReadableStream<Uint8Array> {
    return new ReadableStream({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk);
        }
        controller.close();
      },
    });
  }
  const END = '{"type":"end","reason":"complete"}\n';

  it('gives each piece, also when lines and letters are cut in half', async () => {
    const bytes = new TextEncoder().encode(`{"type":"text","text":"Так"}\n${END}`);
    const onText = vi.fn();
    // Byte 25 is inside a two-byte letter.
    await expect(readAnswer(stream(bytes.slice(0, 25), bytes.slice(25)), onText)).resolves.toBe(
      'complete',
    );
    expect(onText.mock.calls).toEqual([['Так']]);
  });

  it('is unavailable when the connection ends before the answer does', async () => {
    const onText = vi.fn();
    const broken = stream('{"type":"text","text":"Поч"}\n{"type":"te');
    await expect(readAnswer(broken, onText)).resolves.toBe('unavailable');
    expect(onText).toHaveBeenCalledWith('Поч');
  });
});
