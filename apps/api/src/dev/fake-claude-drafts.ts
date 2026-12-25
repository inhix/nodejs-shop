import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';

import { z } from 'zod';

import { FAKE_NOTE } from './fake-claude.js';

/**
 * Lets the stand-in for Claude also draft requests to the developer (#549): a message beginning
 * with "Ідея:" or "Проблема:" comes back as a draft in the person's own words. Everything else
 * goes to the stand-in untouched. For development and tests only.
 */

type Handler = (request: IncomingMessage, response: ServerResponse) => Promise<void>;

const requestSchema = z.looseObject({
  tools: z.array(z.looseObject({ name: z.string() })),
  messages: z.array(z.looseObject({ role: z.string(), content: z.unknown() })),
});
const REQUEST = /^\s*(ідея|проблема)\s*:\s*(\S[\s\S]*)$/iu;

export function withDrafts(fallback: Handler): Handler {
  return async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const draft = request.method === 'POST' ? draftFrom(body.toString('utf8')) : undefined;
    if (draft !== undefined) {
      sendDraft(draft, response);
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

function draftFrom(body: string): Record<string, string> | undefined {
  const parsed = requestSchema.safeParse(JSON.parse(body));
  const offered = parsed.data?.tools.some(({ name }) => name === 'draft_request') ?? false;
  const asked = parsed.data?.messages.at(-1)?.content;
  const [, kind = '', text = ''] = REQUEST.exec(typeof asked === 'string' ? asked : '') ?? [];
  if (!offered || text === '') return undefined;
  const [firstLine = ''] = text.split(/[.\n]/);
  return {
    kind: kind.toLowerCase() === 'ідея' ? 'idea' : 'problem',
    title: firstLine.slice(0, 120),
    text: `${text}\n\n${FAKE_NOTE}`,
    english: 'Written by the test helper: it cannot translate.',
  };
}

function sendDraft(draft: Record<string, string>, response: ServerResponse): void {
  const text = 'Чернетка готова. Перевірте її, за потреби виправте й надішліть.';
  const call = { type: 'tool_use', id: 'toolu_fake', name: 'draft_request', input: {} };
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
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: call },
    {
      type: 'content_block_delta',
      index: 1,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(draft) },
    },
    { type: 'content_block_stop', index: 1 },
    {
      type: 'message_delta',
      delta: { stop_reason: 'tool_use', stop_sequence: null },
      usage: { output_tokens: 1 },
    },
    { type: 'message_stop' },
  ];
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  response.end(
    events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
  );
}
