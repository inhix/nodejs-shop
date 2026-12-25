import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { Logger } from '@nestjs/common';
import type { AssistantEnd, AssistantEvent, RequestDraft } from '@shop/contracts';
import { z } from 'zod';

import type {
  AssistantDrafting,
  AssistantLookup,
  AssistantRequest,
  Composition,
  CompositionRequest,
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
/** For a text that is sent whole: load balancers drop a connection silent for a minute. */
const COMPOSITION_LIMIT_MS = 55_000;
/** If Claude's safety check declines something harmless, another model answers. */
const FALLBACK = { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const };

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

  async compose<T>({ instructions, task, schema }: CompositionRequest<T>): Promise<Composition<T>> {
    try {
      const message = await this.client.beta.messages
        .stream(
          {
            model: MODEL,
            max_tokens: MAX_TOKENS,
            output_config: {
              effort: 'medium',
              // Only its schema: its own parsing would hide why an answer broke off.
              format: { type: 'json_schema', schema: betaZodOutputFormat(schema).schema },
            },
            ...FALLBACK,
            system: instructions,
            messages: [{ role: 'user', content: task }],
          },
          { signal: AbortSignal.timeout(COMPOSITION_LIMIT_MS) },
        )
        .finalMessage();
      this.logUsage(message, 0);
      const end = endOf(message.stop_reason);
      if (end !== 'complete') return { ok: false, reason: end };
      const value = schema.safeParse(JSON.parse(answerIn(message.content)));
      if (value.success) return { ok: true, value: value.data };
      this.logger.warn('Claude broke the rules for a text');
    } catch (error) {
      this.logger.warn(failureOf(error), 'Claude wrote no text');
    }
    return { ok: false, reason: 'unavailable' };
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
    let written = false;
    for (let round = 0; ; round++) {
      // What Claude says after a lookup is a new paragraph, not the end of its last sentence.
      let gap = written ? '\n\n' : '';
      const stream = this.client.beta.messages.stream(
        {
          model: MODEL,
          max_tokens: MAX_TOKENS,
          // Finding the right page of a guide is simple work, and the person is waiting.
          output_config: { effort: 'low' },
          ...FALLBACK,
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
          yield { type: 'text', text: gap + event.delta.text };
          gap = '';
          written = true;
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
        { role: 'user', content: await runLookups(content, request.lookups, this.logFailure) },
      );
    }
  }

  private readonly logFailure = (lookup: string, error: unknown): void => {
    this.logger.error({ err: error, lookup }, 'A lookup of the helper failed');
  };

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
  const input =
    argument === undefined
      ? z.strictObject({})
      : z.strictObject({ [argument.name]: argument.schema });
  return { name, description, input_schema: jsonSchemaOf(input) };
}

function jsonSchemaOf(schema: z.ZodType) {
  // The library's type wants the literal `object`, which every one of these schemas is.
  return z.toJSONSchema(schema, { io: 'input' }) as { type: 'object' };
}

/** The text of the model that finished: one that declined may have begun its own. */
function answerIn(content: Content[]): string {
  return content
    .slice(content.findLastIndex(({ type }) => type === 'fallback') + 1)
    .map((block) => (block.type === 'text' ? block.text : ''))
    .join('');
}

function draftToolOf({ name, description, schema }: AssistantDrafting) {
  return { name, description, input_schema: jsonSchemaOf(schema) };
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

/** Claude's arguments are untrusted output: only what the lookup accepts reaches it. */
async function runLookups(
  content: Content[],
  lookups: readonly AssistantLookup[],
  onFailure: (lookup: string, error: unknown) => void,
): Promise<ToolResult[]> {
  const calls = content.filter((block) => block.type === 'tool_use');
  return Promise.all(
    calls.map(async ({ id, name, input }): Promise<ToolResult> => {
      const result = (text: string, failed = false): ToolResult => ({
        type: 'tool_result',
        tool_use_id: id,
        content: text,
        ...(failed && { is_error: true }),
      });
      const lookup = lookups.find((candidate) => candidate.name === name);
      if (lookup === undefined) return result('Not a valid value.', true);
      const { argument, run } = lookup;
      const given = argument && (input as Record<string, unknown> | null)?.[argument.name];
      const value = argument === undefined ? '' : argument.schema.safeParse(given).data;
      if (value === undefined) return result('Not a valid value.', true);
      try {
        return result(await run(value));
      } catch (error) {
        // The rest of the answer can still help.
        onFailure(name, error);
        return result('This could not be looked up now.', true);
      }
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
