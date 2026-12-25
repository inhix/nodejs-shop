import type { AssistantEvent } from '@shop/contracts';
import { http, HttpResponse } from 'msw/http';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { ClaudeAssistant } from './claude.assistant.js';
import { REQUEST_DRAFTING } from './guide-prompt.js';
import type { AssistantRequest } from './text-assistant.js';

const CLAUDE = 'https://claude.test';
const server = setupServer();
beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});
afterEach(() => {
  server.resetHandlers();
});
afterAll(() => {
  server.close();
});

type Block = Record<string, unknown> & { type: string };

/** A streamed message, as docs/vendor/anthropic/messages-api.md describes it. */
function streamed(blocks: Block[], stopReason: string, end = true) {
  const events: Record<string, unknown>[] = [
    {
      type: 'message_start',
      message: {
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: 'claude-opus-5-6',
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 1 },
      },
    },
  ];
  blocks.forEach((block, index) => {
    const start =
      block.type === 'text'
        ? { ...block, text: '' }
        : block.type === 'tool_use'
          ? { ...block, input: {} }
          : block;
    events.push({ type: 'content_block_start', index, content_block: start });
    if (block.type === 'text') {
      const delta = { type: 'text_delta', text: block.text };
      events.push({ type: 'content_block_delta', index, delta });
    }
    if (block.type === 'tool_use') {
      const delta = { type: 'input_json_delta', partial_json: JSON.stringify(block.input) };
      events.push({ type: 'content_block_delta', index, delta });
    }
    events.push({ type: 'content_block_stop', index });
  });
  if (end) {
    const delta = { stop_reason: stopReason, stop_sequence: null };
    events.push({ type: 'message_delta', delta, usage: { output_tokens: 5 } });
    events.push({ type: 'message_stop' });
  } else {
    const error = { type: 'overloaded_error', message: 'Overloaded' };
    events.push({ type: 'error', error });
  }
  return new HttpResponse(
    events
      .map((event) => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`)
      .join(''),
    { headers: { 'content-type': 'text/event-stream' } },
  );
}

interface Sent {
  tool_choice: unknown;
  messages: { role: string; content: unknown }[];
  [name: string]: unknown;
}

/** Answers the requests in turn (the last answer repeats) and keeps what was sent. */
function claude(...answers: (() => Response)[]) {
  const sent: Sent[] = [];
  const headers: Headers[] = [];
  server.use(
    http.post(`${CLAUDE}/v1/messages`, async ({ request }) => {
      headers.push(request.headers);
      sent.push((await request.json()) as Sent);
      const answer = answers[Math.min(sent.length, answers.length) - 1];
      if (answer === undefined) throw new Error('No answer prepared');
      return answer();
    }),
  );
  return { sent, headers };
}

const run = vi.fn((topic: string) => `Text of ${topic}`);

async function ask(
  signal = new AbortController().signal,
  drafting?: AssistantRequest['drafting'],
): Promise<AssistantEvent[]> {
  const request: AssistantRequest = {
    instructions: 'RULES',
    context: 'PAGE',
    messages: [{ role: 'user', text: 'Як?' }],
    lookups: [
      {
        name: 'open_topic',
        description: 'Opens a topic',
        argument: { name: 'topic', schema: z.enum(['orders', 'money']) },
        run,
      },
    ],
    drafting,
    signal,
  };
  const events: AssistantEvent[] = [];
  const assistant = new ClaudeAssistant({ apiKey: 'secret-key', baseUrl: CLAUDE });
  for await (const event of assistant.answer(request)) events.push(event);
  return events;
}

const text = (value: string): Block => ({ type: 'text', text: value });
const call = (id: string, input: unknown): Block => ({
  type: 'tool_use',
  id,
  name: 'open_topic',
  input,
});

describe('ClaudeAssistant', () => {
  it('streams the answer and says it is complete', async () => {
    const { sent, headers } = claude(() => streamed([text('Так.')], 'end_turn'));
    expect(await ask()).toEqual([
      { type: 'text', text: 'Так.' },
      { type: 'end', reason: 'complete' },
    ]);
    expect(headers[0]?.get('authorization')).toBe('Bearer secret-key');
    expect(headers[0]?.get('anthropic-beta')).toContain('server-side-fallback-2026-07-01');
    expect(sent[0]).toMatchObject({
      model: 'claude-opus-5-6',
      stream: true,
      fallbacks: 'default',
      system: [{ text: 'RULES', cache_control: { type: 'ephemeral' } }, { text: 'PAGE' }],
      messages: [{ role: 'user', content: 'Як?' }],
    });
  });

  it('runs a lookup and answers from its result', async () => {
    const thinking = { type: 'thinking', thinking: '', signature: 'sig' };
    const { sent } = claude(
      () => streamed([thinking, call('t1', { topic: 'orders' })], 'tool_use'),
      () => streamed([text('Ось як.')], 'end_turn'),
    );
    expect((await ask()).at(-1)).toEqual({ type: 'end', reason: 'complete' });
    expect(run).toHaveBeenCalledWith('orders');
    // Its thinking goes back unchanged, as the API requires.
    expect(sent[1]?.messages.slice(1)).toMatchObject([
      { role: 'assistant', content: [thinking, { type: 'tool_use', id: 't1' }] },
      {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 't1', content: 'Text of orders' }],
      },
    ]);
  });

  it.each([{ topic: 'users' }, { other: 'orders' }, {}])(
    'refuses a value the lookup does not list: %j',
    async (input) => {
      run.mockClear();
      const { sent } = claude(
        () => streamed([call('t1', input)], 'tool_use'),
        () => streamed([text('Не знаю.')], 'end_turn'),
      );
      await ask();
      expect(run).not.toHaveBeenCalled();
      expect(sent[1]?.messages.at(-1)?.content).toMatchObject([{ is_error: true }]);
    },
  );

  it('starts a new paragraph after a lookup (#573)', async () => {
    claude(
      () => streamed([text('Зараз подивлюся.'), call('t1', { topic: 'orders' })], 'tool_use'),
      () => streamed([text('1. Відкрийте '), text('замовлення.')], 'end_turn'),
    );
    const said = (await ask()).map((event) => (event.type === 'text' ? event.text : ''));
    expect(said.join('')).toBe('Зараз подивлюся.\n\n1. Відкрийте замовлення.');
  });

  it('goes on when a lookup fails', async () => {
    run.mockImplementationOnce(() => {
      throw new Error('Database down');
    });
    const { sent } = claude(
      () => streamed([call('t1', { topic: 'orders' })], 'tool_use'),
      () => streamed([text('Не вдалося.')], 'end_turn'),
    );
    expect((await ask()).at(-1)).toEqual({ type: 'end', reason: 'complete' });
    const [result] = sent[1]?.messages.at(-1)?.content as { content: string }[];
    expect(result).toMatchObject({ is_error: true });
    expect(result?.content).not.toContain('Database');
  });

  it('stops looking things up after three rounds', async () => {
    const { sent } = claude(
      () => streamed([call('t1', { topic: 'orders' })], 'tool_use'),
      () => streamed([call('t2', { topic: 'orders' })], 'tool_use'),
      () => streamed([call('t3', { topic: 'orders' })], 'tool_use'),
      () => streamed([text('Годі.')], 'end_turn'),
    );
    await ask();
    expect(sent.map(({ tool_choice }) => tool_choice)).toEqual([
      { type: 'auto' },
      { type: 'auto' },
      { type: 'auto' },
      { type: 'none' },
    ]);
  });

  it("runs only the second model's lookups when the first one declined", async () => {
    run.mockClear();
    const fallback = {
      type: 'fallback',
      from: { model: 'claude-opus-5-6' },
      to: { model: 'claude-opus-4-8' },
      trigger: { type: 'refusal' },
    };
    const { sent } = claude(
      () =>
        streamed(
          [call('t1', { topic: 'orders' }), fallback, call('t2', { topic: 'money' })],
          'tool_use',
        ),
      () => streamed([text('Так.')], 'end_turn'),
    );
    await ask();
    expect(run.mock.calls).toEqual([['money']]);
    expect(sent[1]?.messages[1]?.content).toMatchObject([{ type: 'fallback' }, { id: 't2' }]);
  });

  it.each([
    ['max_tokens', 'cut_off'],
    ['refusal', 'refused'],
    ['pause_turn', 'unavailable'],
  ])('ends %s as %s', async (stopReason, reason) => {
    claude(() => streamed([text('Поч')], stopReason));
    expect((await ask()).at(-1)).toEqual({ type: 'end', reason });
  });

  it('ends as unavailable when Claude refuses the call, e.g. at the spend limit', async () => {
    const error = { type: 'invalid_request_error', message: 'You have reached your limits' };
    const { sent } = claude(() => HttpResponse.json({ type: 'error', error }, { status: 400 }));
    expect(await ask()).toEqual([{ type: 'end', reason: 'unavailable' }]);
    expect(sent).toHaveLength(1);
  });

  it('keeps what was written when Claude fails half-way', async () => {
    claude(() => streamed([text('Поч')], '', false));
    expect(await ask()).toEqual([
      { type: 'text', text: 'Поч' },
      { type: 'end', reason: 'unavailable' },
    ]);
  });

  describe('drafting a request to the developer', () => {
    const DRAFT = {
      kind: 'idea',
      title: 'Подарункові сертифікати',
      text: 'Покупці питають про сертифікати.',
      english: 'Customers ask for gift cards.',
    };
    const drafted = (input: unknown): Block => ({
      type: 'tool_use',
      id: 'd1',
      name: 'draft_request',
      input,
    });
    const withDrafts = () => ask(undefined, REQUEST_DRAFTING);

    it('gives the draft to the person and ends there', async () => {
      const { sent } = claude(() => streamed([text('Перевірте.'), drafted(DRAFT)], 'tool_use'));
      expect(await withDrafts()).toEqual([
        { type: 'text', text: 'Перевірте.' },
        { type: 'draft', draft: DRAFT },
        { type: 'end', reason: 'complete' },
      ]);
      expect(sent).toHaveLength(1);
      expect(sent[0]?.tools).toMatchObject([
        { name: 'open_topic' },
        {
          name: 'draft_request',
          input_schema: { type: 'object', required: ['kind', 'title', 'text', 'english'] },
        },
      ]);
    });

    it('sends a draft that breaks the rules back to Claude', async () => {
      const { sent } = claude(
        () => streamed([drafted({ ...DRAFT, title: '' })], 'tool_use'),
        () => streamed([drafted(DRAFT)], 'tool_use'),
      );
      expect(await withDrafts()).toContainEqual({ type: 'draft', draft: DRAFT });
      expect(sent[1]?.messages.at(-1)?.content).toMatchObject([
        { tool_use_id: 'd1', is_error: true },
      ]);
    });

    it('does not exist for someone who cannot send it', async () => {
      const { sent } = claude(
        () => streamed([drafted(DRAFT)], 'tool_use'),
        () => streamed([text('Ні.')], 'end_turn'),
      );
      expect((await ask()).map(({ type }) => type)).toEqual(['text', 'end']);
      expect(sent[0]?.tools).toHaveLength(1);
    });
  });

  it('says nothing more once nobody is waiting', async () => {
    claude(() => streamed([text('Так.')], 'end_turn'));
    expect(await ask(AbortSignal.abort())).toEqual([]);
  });
});

describe('ClaudeAssistant.compose', () => {
  const schema = z.strictObject({ description: z.string().max(20) });
  const compose = () =>
    new ClaudeAssistant({ apiKey: 'secret-key', baseUrl: CLAUDE }).compose({
      instructions: 'RULES',
      task: 'Task: write',
      schema,
    });

  it('asks for the shape and returns what fits it', async () => {
    const { sent } = claude(() => streamed([text('{"description":"Льон."}')], 'end_turn'));
    expect(await compose()).toEqual({ ok: true, value: { description: 'Льон.' } });
    expect(sent[0]).toMatchObject({
      model: 'claude-opus-5-6',
      fallbacks: 'default',
      system: 'RULES',
      messages: [{ role: 'user', content: 'Task: write' }],
      output_config: {
        format: {
          type: 'json_schema',
          schema: { required: ['description'], additionalProperties: false },
        },
      },
    });
  });

  it('takes only the text of the model that finished', async () => {
    const fallback = {
      type: 'fallback',
      from: { model: 'claude-opus-5-6' },
      to: { model: 'claude-opus-4-8' },
    };
    claude(() =>
      streamed([text('{"descr'), fallback, text('{"description":"Льон."}')], 'end_turn'),
    );
    expect(await compose()).toEqual({ ok: true, value: { description: 'Льон.' } });
  });

  it.each([
    ['refusal', 'refused'],
    ['max_tokens', 'cut_off'],
    ['schema_enforcement_failed', 'unavailable'],
  ])('uses nothing of an answer that stopped with %s', async (stop, reason) => {
    claude(() => streamed([text('{"description":"Льон."}')], stop));
    expect(await compose()).toEqual({ ok: false, reason });
  });

  it.each(['not JSON', '{"description":"Довше, ніж дозволяє схема."}', '{}'])(
    'refuses an answer that breaks the rules: %s',
    async (answer) => {
      claude(() => streamed([text(answer)], 'end_turn'));
      expect(await compose()).toEqual({ ok: false, reason: 'unavailable' });
    },
  );

  it('says when Claude cannot be reached', async () => {
    claude(() => new HttpResponse(null, { status: 401 }));
    expect(await compose()).toEqual({ ok: false, reason: 'unavailable' });
  });
});
