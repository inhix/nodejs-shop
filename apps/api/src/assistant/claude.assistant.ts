import Anthropic from '@anthropic-ai/sdk';
import { Logger } from '@nestjs/common';
import type { AssistantEnd, AssistantEvent, RequestDraft } from '@shop/contracts';
import { z } from 'zod';

import type {
  AssistantDrafting,
  AssistantLookup,
  AssistantRequest,
  TextAssistant,
} from './text-assistant.js';

type Beta = Anthropic.Beta.Messages.BetaMessage;
type Content = Anthropic.Beta.Messages.BetaContentBlock;
type MessageParam = Anthropic.Beta.Messages.BetaMessageParam;
type ToolResult = Anthropic.Beta.Messages.BetaToolResultBlockParam;

const MODEL = 'claude-opus-5-6';
/** Thinking counts too. An answer is a few sentences and steps, so this is far above it. */
const MAX_TOKENS = 8000;
/** Rounds of lookups for one question; after them Claude must answer with what it has. */
const MAX_LOOKUP_ROUNDS = 3;
/** For the whole answer, lookups included: a person is waiting. */
const ANSWER_LIMIT_MS = 90_000;

export interface ClaudeOptions {
  readonly apiKey: string;
  readonly baseUrl: string;
}

/** Claude through Anthropic's own library (docs/vendor/anthropic/messages-api.md, ADR 0038). */
export class ClaudeAssistant implements TextAssistant {
  private readonly logger = new Logger(ClaudeAssistant.name);
  private readonly client: Anthropic;

  constructor({ apiKey, baseUrl }: ClaudeOptions) {
    this.client = new Anthropic({
      apiKey,
      baseURL: baseUrl,
      // Only our validated config decides: the library would read these from the environment.
      authToken: null,
      maxRetries: 1,
      // Its debug logs contain whole requests.
      logLevel: 'off',
    });
  }

  async *answer(request: AssistantRequest): AsyncGenerator<AssistantEvent> {
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(ANSWER_LIMIT_MS)]);
    try {
      yield { type: 'end', reason: yield* this.converse(request, signal) };
    } catch (error) {
      // Nobody is reading any more: nothing failed.
      if (request.signal.aborted) return;
      this.logger.warn(failureOf(error), 'Claude did not answer');
      yield { type: 'end', reason: 'unavailable' };
    }
  }

  /** Streams the text; between rounds it runs the lookups Claude asked for. */
  private async *converse(
    request: AssistantRequest,
    signal: AbortSignal,
  ): AsyncGenerator<AssistantEvent, AssistantEnd> {
    const messages: MessageParam[] = request.messages.map(({ role, text }) => ({
      role,
      content: text,
    }));
    for (let round = 0; ; round++) {
      const stream = this.client.beta.messages.stream(
        {
          model: MODEL,
          max_tokens: MAX_TOKENS,
          // Finding the right page of a guide is simple work, and the person is waiting.
          output_config: { effort: 'low' },
          // If Claude's safety check declines a harmless question, another model answers it.
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          system: [
            { type: 'text', text: request.instructions, cache_control: { type: 'ephemeral' } },
            { type: 'text', text: request.context },
          ],
          tools: [
            ...request.lookups.map(toolOf),
            ...(request.drafting === undefined ? [] : [draftToolOf(request.drafting)]),
          ],
          tool_choice: { type: round < MAX_LOOKUP_ROUNDS ? 'auto' : 'none' },
          messages,
        },
        { signal },
      );
      for await (const event of stream) {
        if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
          yield { type: 'text', text: event.delta.text };
        }
      }
      const message = await stream.finalMessage();
      this.logUsage(message, round);
      if (message.stop_reason !== 'tool_use') return endOf(message.stop_reason);

      const content = withoutDeclinedCalls(message.content);
      const draft = request.drafting && draftIn(content, request.drafting);
      if (draft !== undefined) {
        // The person decides what happens with it, so the answer is over.
        yield { type: 'draft', draft };
        return 'complete';
      }
      messages.push(
        { role: 'assistant', content },
        { role: 'user', content: await runLookups(content, request.lookups) },
      );
    }
  }

  /** What it cost, never what was said (#323). */
  private logUsage({ model, stop_reason, usage }: Beta, round: number): void {
    this.logger.log(
      {
        model,
        round,
        stopReason: stop_reason,
        inputTokens: usage.input_tokens,
        cacheReadTokens: usage.cache_read_input_tokens,
        cacheWriteTokens: usage.cache_creation_input_tokens,
        outputTokens: usage.output_tokens,
      },
      'Claude answered',
    );
  }
}

function toolOf({ name, description, argument }: AssistantLookup) {
  return {
    name,
    description,
    input_schema: {
      type: 'object' as const,
      properties: { [argument.name]: { type: 'string', enum: [...argument.values] } },
      required: [argument.name],
      additionalProperties: false,
    },
  };
}

function draftToolOf({ name, description, schema }: AssistantDrafting) {
  // The library's type wants the literal `object`, which this schema always is.
  const input = z.toJSONSchema(schema, { io: 'input' }) as { type: 'object' };
  return { name, description, input_schema: input };
}

/** Undefined also for a draft that breaks the rules: Claude is then told so, and tries again. */
function draftIn(
  content: Content[],
  { name, schema }: AssistantDrafting,
): RequestDraft | undefined {
  const call = content.find((block) => block.type === 'tool_use' && block.name === name);
  return call?.type === 'tool_use' ? schema.safeParse(call.input).data : undefined;
}

/**
 * When one model declined and another went on, the first one's thinking and calls must not be
 * sent back (docs/vendor/anthropic/messages-api.md); its text and the `fallback` mark stay.
 */
function withoutDeclinedCalls(content: Content[]): Content[] {
  const last = content.findLastIndex(({ type }) => type === 'fallback');
  return content.filter(
    ({ type }, index) =>
      index >= last || !['thinking', 'redacted_thinking', 'tool_use'].includes(type),
  );
}

/** Claude's arguments are untrusted output: only a listed value reaches the lookup. */
async function runLookups(
  content: Content[],
  lookups: readonly AssistantLookup[],
): Promise<ToolResult[]> {
  const calls = content.filter((block) => block.type === 'tool_use');
  return Promise.all(
    calls.map(async ({ id, name, input }): Promise<ToolResult> => {
      const lookup = lookups.find((candidate) => candidate.name === name);
      const value = lookup && (input as Record<string, unknown> | null)?.[lookup.argument.name];
      if (typeof value !== 'string' || !lookup?.argument.values.includes(value)) {
        return {
          type: 'tool_result',
          tool_use_id: id,
          content: 'Not a valid value.',
          is_error: true,
        };
      }
      return { type: 'tool_result', tool_use_id: id, content: await lookup.run(value) };
    }),
  );
}

function endOf(reason: Beta['stop_reason']): AssistantEnd {
  if (reason === 'end_turn' || reason === 'stop_sequence') return 'complete';
  if (reason === 'max_tokens' || reason === 'model_context_window_exceeded') return 'cut_off';
  return reason === 'refusal' ? 'refused' : 'unavailable';
}

/** Never the error's message: it can quote the request. */
function failureOf(error: unknown): Record<string, unknown> {
  if (error instanceof Anthropic.APIError) {
    return { status: error.status as unknown, type: error.type, requestId: error.requestID };
  }
  return { failure: error instanceof Error ? error.name : typeof error };
}
