import type { AssistantEnd, AssistantEvent, AssistantMessage, RequestDraft } from '@shop/contracts';
import type { z } from 'zod';

/** Something the assistant may look up while it answers. It only reads, never changes anything. */
export interface AssistantLookup {
  readonly name: string;
  readonly description: string;
  /** Its one argument, if any. Only what the schema accepts reaches `run`. */
  readonly argument?: { readonly name: string; readonly schema: z.ZodType<string> };
  /** `value` is empty without an argument. */
  readonly run: (value: string) => string | Promise<string>;
}

/**
 * A draft the assistant may write for the person to check and send themselves. It becomes a
 * `draft` event and ends the answer; the assistant cannot send it.
 */
export interface AssistantDrafting {
  readonly name: string;
  readonly description: string;
  readonly schema: z.ZodType<RequestDraft>;
}

export interface AssistantRequest {
  /** The rules and what never changes between questions, so the provider can cache it. */
  readonly instructions: string;
  /** What belongs to this question only, e.g. the page the person is on. */
  readonly context: string;
  /** The conversation, ending with the question. */
  readonly messages: readonly AssistantMessage[];
  readonly lookups: readonly AssistantLookup[];
  /** Undefined when this person cannot send requests. */
  readonly drafting?: AssistantDrafting | undefined;
  /** Aborted when nobody waits for the answer any more. */
  readonly signal: AbortSignal;
}

/** One text to write, answered whole and in a fixed shape. */
export interface CompositionRequest<T> {
  readonly instructions: string;
  readonly task: string;
  /** The answer's shape, its limits included: what breaks them is not an answer. */
  readonly schema: z.ZodType<T>;
}

export type Composition<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: Exclude<AssistantEnd, 'complete'> };

/**
 * Writes text with a language model (ADR 0038). Business code depends on this, never on Claude.
 * The answer always ends with one `end` event; a failure is that event, never an exception.
 */
export interface TextAssistant {
  answer(request: AssistantRequest): AsyncIterable<AssistantEvent>;
  /** Never throws because of the model: a failure is a `reason`. */
  compose<T>(request: CompositionRequest<T>): Promise<Composition<T>>;
}

export const TEXT_ASSISTANT = Symbol('TEXT_ASSISTANT');
