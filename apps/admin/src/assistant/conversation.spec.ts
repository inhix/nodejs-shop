import { assistantQuestionSchema } from '@shop/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
  changed,
  drafted,
  hasContacts,
  messagesFor,
  originalOf,
  refusalOf,
  requestProblemOf,
  toSend,
} from './conversation';
import type { DraftedRequest, Exchange } from './conversation';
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

  it('includes the draft as the administrator changed it, and whether it was sent', () => {
    const draft = { kind: 'idea', title: 'Сертифікати', text: 'Треба.', english: 'x' } as const;
    const request = drafted(draft, [{ role: 'user', text: 'Хочу' }], []);
    const answers = [
      request,
      { ...request, state: { number: 1, url: 'https://github.test/1' } },
      { ...request, maybeSent: true },
    ].map((one) => {
      const exchange = { question: 'Хочу', answer: '', end: 'complete', request: one } as const;
      return messagesFor([exchange], 'Зміни назву')[1]?.text;
    });
    expect(answers[0]).toBe('[draft_request, not sent]\nСертифікати\nТреба.');
    expect(answers[1]).toContain('sent by the administrator');
    expect(answers[2]).toContain('may have been sent already');
  });

  it("keeps the administrator's own words for the developer", () => {
    expect(originalOf(messagesFor([said(1)], 'А це?'))).toBe('Питання 1\nА це?');
  });

  it('tells a request that was not sent from one that may have been', () => {
    expect(requestProblemOf(503, 'request_not_sent')).toBe('not_sent');
    expect(requestProblemOf(503, 'request_maybe_sent')).toBe('maybe');
    expect(requestProblemOf(500, 'internal_error')).toBe('maybe');
    expect(requestProblemOf(429, 'rate_limited')).toBe('limit');
    expect(requestProblemOf(400, 'validation_failed')).toBe('invalid');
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

describe('what the developer is sent (#573)', () => {
  const DRAFT = { kind: 'idea', title: 'Сертифікати', text: 'Треба.', english: 'Cards.' } as const;
  const WORDS = [{ role: 'user', text: 'що з замовленням Олени, 050 123 45 67?' }] as const;
  const request = drafted(DRAFT, WORDS, []);

  it('is the draft, without the words from the chat unless they are added', () => {
    expect(toSend(request)).toEqual(DRAFT);
    expect(toSend({ ...request, withOriginal: true })).toEqual({
      ...DRAFT,
      original: WORDS[0].text,
    });
    expect(toSend({ ...request, withOriginal: true, original: ' ' })).toEqual(DRAFT);
  });

  it('leaves the English version out once the text is changed, as what was removed is still in it', () => {
    const { english, ...rest } = DRAFT;
    expect(toSend(changed(request, { text: 'Інше.' }))).toEqual({ ...rest, text: 'Інше.' });
    expect(toSend(changed(request, { title: 'Інше' }))).not.toHaveProperty('english');
    expect(toSend(changed(request, { kind: 'problem' }))).toHaveProperty('english', english);
  });

  it('has no invisible characters, which the API refuses', () => {
    const pasted = { ...DRAFT, title: 'Серти\u00adфікати', text: '\ufeffТреба.' };
    expect(toSend(drafted(pasted, WORDS, []))).toEqual(DRAFT);
  });

  it('warns about a phone or an email, but not about order and waybill numbers', () => {
    const says = (text: string) => hasContacts(changed(request, { text }));
    for (const text of ['0501234567', '+38 (050) 123-45-67', 'a@b.ua'])
      expect(says(text)).toBe(true);
    for (const text of ['№100018', '20450000000001', '2026-12-25']) expect(says(text)).toBe(false);
    // Words that are not sent need no warning.
    expect(hasContacts(request)).toBe(false);
    expect(hasContacts({ ...request, withOriginal: true })).toBe(true);
  });

  it('keeps the warning that it may have been sent, also in the next draft', () => {
    const unsure: DraftedRequest = { ...request, state: 'maybe', maybeSent: true };
    expect(changed(unsure, { text: 'Інше.' }).maybeSent).toBe(true);
    const before: Exchange[] = [{ ...said(1), request: unsure }];
    expect(drafted(DRAFT, WORDS, before).maybeSent).toBe(true);
    const sent = { ...unsure, state: { number: 1, url: 'https://github.test/1' } };
    expect(drafted(DRAFT, WORDS, [{ ...said(1), request: sent }]).maybeSent).toBe(false);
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
    await expect(
      readAnswer(stream(bytes.slice(0, 25), bytes.slice(25)), onText, vi.fn()),
    ).resolves.toBe('complete');
    expect(onText.mock.calls).toEqual([['Так']]);
  });

  it('is unavailable when the connection ends before the answer does', async () => {
    const onText = vi.fn();
    const broken = stream('{"type":"text","text":"Поч"}\n{"type":"te');
    await expect(readAnswer(broken, onText, vi.fn())).resolves.toBe('unavailable');
    expect(onText).toHaveBeenCalledWith('Поч');
  });
});
