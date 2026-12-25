import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';

import { z } from 'zod';

import { fakeProductText } from './fake-claude-texts.js';
import { FAKE_NOTE } from './fake-claude.js';

/**
 * What the stand-in for Claude cannot do by itself (#549), for development and tests only:
 *
 * - "Ідея: …" or "Проблема: …" comes back as a draft of a request in the person's own words;
 * - "Замовлення 100018", "Це замовлення", "Товар: льон", "Що потребує уваги?" and "Що
 *   закінчується?" look that up in the shop and read the result out;
 * - product texts (`fake-claude-texts.ts`).
 *
 * Everything else goes to the stand-in untouched.
 */

type Handler = (request: IncomingMessage, response: ServerResponse) => Promise<void>;

const requestSchema = z.looseObject({
  tools: z.array(z.looseObject({ name: z.string() })),
  messages: z.array(z.looseObject({ role: z.string(), content: z.unknown() })),
});
const LOOKUP_ID = 'toolu_fake_lookup';
const lookupResultSchema = z.tuple([
  z.looseObject({ tool_use_id: z.literal(LOOKUP_ID), content: z.string() }),
]);
const REQUEST = /^\s*(ідея|проблема)\s*:\s*(\S[\s\S]*)$/iu;

export function withExtras(fallback: Handler): Handler {
  return async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const blocks = request.method === 'POST' ? answerTo(body.toString('utf8')) : undefined;
    if (blocks !== undefined) {
      send(blocks, response);
      return;
    }
    const again = Object.assign(Readable.from(body.length === 0 ? [] : [body]), {
      method: request.method,
      url: request.url,
    });
    // The stand-in reads only the method, the address and the body.
    await fallback(again as unknown as IncomingMessage, response);
  };
}

type Block =
  | { readonly type: 'text'; readonly text: string }
  | {
      readonly type: 'tool_use';
      readonly id: string;
      readonly name: string;
      readonly input: object;
    };

function answerTo(body: string): Block[] | undefined {
  const request: unknown = JSON.parse(body);
  const written = fakeProductText(request);
  if (written !== undefined) return [{ type: 'text', text: written }];
  const parsed = requestSchema.safeParse(request);
  if (!parsed.success) return undefined;
  const last = parsed.data.messages.at(-1)?.content;
  const result = lookupResultSchema.safeParse(last);
  if (result.success) {
    return [{ type: 'text', text: `${linked(result.data[0].content)}\n\n${FAKE_NOTE}` }];
  }
  if (typeof last !== 'string') return undefined;
  const call = draftOf(last) ?? lookupOf(last);
  if (call === undefined || !parsed.data.tools.some(({ name }) => name === call.name)) {
    return undefined;
  }
  const text = 'Чернетка готова. Перевірте її, за потреби виправте й надішліть.';
  return call.name === 'draft_request' ? [{ type: 'text', text }, call] : [call];
}

function draftOf(asked: string): Extract<Block, { type: 'tool_use' }> | undefined {
  const [, kind = '', text = ''] = REQUEST.exec(asked) ?? [];
  if (text === '') return undefined;
  const [firstLine = ''] = text.split(/[.\n]/);
  const input = {
    kind: kind.toLowerCase() === 'ідея' ? 'idea' : 'problem',
    title: firstLine.slice(0, 120),
    text: `${text}\n\n${FAKE_NOTE}`,
    english: 'Written by the test helper: it cannot translate.',
  };
  return { type: 'tool_use', id: 'toolu_fake', name: 'draft_request', input };
}

function lookupOf(asked: string): Extract<Block, { type: 'tool_use' }> | undefined {
  const call = (name: string, input: object) =>
    ({ type: 'tool_use', id: LOOKUP_ID, name, input }) as const;
  const number = /^\s*замовлення\s*№?\s*(\d{1,10})\s*$/iu.exec(asked)?.[1];
  if (number !== undefined) return call('look_up_order', { number });
  if (/^\s*це замовлення\s*$/iu.test(asked)) return call('look_up_order', { number: 'this' });
  const search = /^\s*товар\s*:\s*(\S.*)$/iu.exec(asked)?.[1];
  if (search !== undefined) return call('find_products', { search });
  if (/^\s*що потребує уваги\??\s*$/iu.test(asked)) return call('what_needs_attention', {});
  return /^\s*що закінчується\??\s*$/iu.test(asked) ? call('low_stock', {}) : undefined;
}

/** Claude writes the addresses it is given as links. */
function linked(text: string): string {
  return text.replace(/\/(?:orders\?q=\d+|products\/[\da-f-]{36})/g, '[відкрити]($&)');
}

function send(blocks: readonly Block[], response: ServerResponse): void {
  const calls = blocks.some(({ type }) => type === 'tool_use');
  const message = {
    id: 'msg_fake',
    type: 'message',
    role: 'assistant',
    model: 'fake-claude',
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  };
  const events = [
    { type: 'message_start', message },
    ...blocks.flatMap((block, index) => [
      {
        type: 'content_block_start',
        index,
        content_block: block.type === 'text' ? { ...block, text: '' } : { ...block, input: {} },
      },
      {
        type: 'content_block_delta',
        index,
        delta:
          block.type === 'text'
            ? { type: 'text_delta', text: block.text }
            : { type: 'input_json_delta', partial_json: JSON.stringify(block.input) },
      },
      { type: 'content_block_stop', index },
    ]),
    {
      type: 'message_delta',
      delta: { stop_reason: calls ? 'tool_use' : 'end_turn', stop_sequence: null },
      usage: { output_tokens: 1 },
    },
    { type: 'message_stop' },
  ];
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  response.end(
    events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
  );
}
