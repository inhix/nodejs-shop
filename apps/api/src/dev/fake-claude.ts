import type { IncomingMessage, ServerResponse } from 'node:http';

import { z } from 'zod';

/**
 * A stand-in for Claude's Messages API (#549, docs/vendor/anthropic/messages-api.md), for
 * development and tests only. It understands nothing: it picks the guide's question with the
 * most words in common, opens that topic as Claude would, and reads its answer out.
 */

const requestSchema = z.object({
  stream: z.literal(true),
  system: z.array(z.object({ text: z.string() })),
  messages: z.array(
    z.object({
      role: z.enum(['user', 'assistant']),
      content: z.union([z.string(), z.array(z.looseObject({ type: z.string() }))]),
    }),
  ),
});

type FakeRequest = z.infer<typeof requestSchema>;
type Send = (event: { type: string } & Record<string, unknown>) => void;

/** Says so in every answer, so nobody takes it for the real one. */
export const FAKE_NOTE = '(Це тестовий помічник: він лише зачитує довідку.)';
const DOES_NOT_KNOW = 'На жаль, у довідці про це нічого немає. Запитайте власника магазину.';

interface Question {
  readonly topic: string;
  readonly address: string;
  readonly text: string;
}

export interface FakeClaudeOptions {
  /** Between two pieces of an answer, so it appears bit by bit as a real one does. */
  readonly delayMs?: number;
}

export function createFakeClaude({ delayMs = 0 }: FakeClaudeOptions = {}) {
  return async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const path = new URL(request.url ?? '/', 'http://fake').pathname;
    if (request.method !== 'POST' || path !== '/v1/messages') {
      response.writeHead(path === '/' ? 200 : 404).end('Fake Claude (development only)\n');
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const parsed = requestSchema.safeParse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    if (!parsed.success) {
      const error = { type: 'invalid_request_error', message: 'Not a request the fake knows' };
      response
        .writeHead(400, { 'content-type': 'application/json' })
        .end(JSON.stringify({ type: 'error', error }));
      return;
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    await respond(parsed.data, delayMs, (event) => {
      response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    });
    response.end();
  };
}

async function respond(request: FakeRequest, delayMs: number, send: Send): Promise<void> {
  send({
    type: 'message_start',
    message: {
      id: 'msg_fake',
      type: 'message',
      role: 'assistant',
      model: 'fake-claude',
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    },
  });
  const asked = request.messages.findLast(({ content }) => typeof content === 'string');
  const question = closest(request, typeof asked?.content === 'string' ? asked.content : '');
  const opened = toolResultOf(request);
  if (question !== undefined && opened === undefined) openTopic(question.topic, send);
  else {
    const text = question === undefined ? DOES_NOT_KNOW : answerFrom(opened ?? '', question);
    await write(`${text}\n\n${FAKE_NOTE}`, delayMs, send);
  }
  send({ type: 'message_stop' });
}

function openTopic(topic: string, send: Send): void {
  const block = { type: 'tool_use', id: 'toolu_fake', name: 'open_topic', input: {} };
  send({ type: 'content_block_start', index: 0, content_block: block });
  const delta = { type: 'input_json_delta', partial_json: JSON.stringify({ topic }) };
  send({ type: 'content_block_delta', index: 0, delta });
  send({ type: 'content_block_stop', index: 0 });
  stop('tool_use', send);
}

async function write(text: string, delayMs: number, send: Send): Promise<void> {
  send({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
  for (const piece of text.match(/\s*\S+|\s+$/g) ?? []) {
    send({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: piece } });
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  send({ type: 'content_block_stop', index: 0 });
  stop('end_turn', send);
}

function stop(reason: string, send: Send): void {
  const delta = { stop_reason: reason, stop_sequence: null };
  send({ type: 'message_delta', delta, usage: { output_tokens: 1 } });
}

/** The topic the shop sent back in this round, if any. */
function toolResultOf({ messages }: FakeRequest): string | undefined {
  const last = messages.at(-1)?.content;
  if (typeof last !== 'object') return undefined;
  const result = last.find(({ type }) => type === 'tool_result');
  return typeof result?.content === 'string' ? result.content : undefined;
}

/** The guide's question most like this one, from the list in the instructions. */
function closest({ system }: FakeRequest, asked: string): Question | undefined {
  const lines = (system[0]?.text ?? '').matchAll(/^- (\/help\/([a-z-]+)#[a-z-]+) (.+)$/gm);
  const wanted = stems(asked);
  let best: Question | undefined;
  let bestScore = 0;
  for (const [, address = '', topic = '', text = ''] of lines) {
    const words = stems(text);
    const common = [...wanted].filter((word) => words.has(word)).length;
    const score = common === 0 ? 0 : common + common / words.size;
    if (score > bestScore) {
      best = { topic, address, text };
      bestScore = score;
    }
  }
  return best;
}

/** Words of four letters or more without their endings: замовлення, замовленні → замов. */
function stems(text: string): Set<string> {
  const words = text.toLowerCase().match(/[\p{L}’']{4,}/gu) ?? [];
  return new Set(words.map((word) => word.slice(0, 5)));
}

function answerFrom(topic: string, { address, text }: Question): string {
  const section = topic.split('\n## ').find((part) => part.includes(`(${address})`)) ?? '';
  const answer = section.split('\n').slice(1).join('\n').trim();
  return `${answer}\n\nДокладніше: [${text}](${address})`;
}
