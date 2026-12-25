import { z } from 'zod';

import { httpUrlSchema, lineTextSchema, longTextSchema } from '../common/text.js';

/**
 * `GET /admin/assistant`: whether the helper is set up, so the admin knows to show it (#549), and
 * whether this person can send requests to the developer through it.
 */
export const assistantStatusSchema = z.object({ available: z.boolean(), requests: z.boolean() });

export type AssistantStatus = z.infer<typeof assistantStatusSchema>;

export const ASSISTANT_QUESTION_MAX = 1000;
/** The question and what was said before it. The browser keeps the conversation, not the shop. */
export const ASSISTANT_MESSAGES_MAX = 11;

const assistantMessageSchema = z.discriminatedUnion('role', [
  z.strictObject({ role: z.literal('user'), text: longTextSchema(ASSISTANT_QUESTION_MAX) }),
  z.strictObject({ role: z.literal('assistant'), text: longTextSchema(12_000) }),
]);

export type AssistantMessage = z.infer<typeof assistantMessageSchema>;

/** `POST /admin/assistant/questions`: the conversation so far, ending with the new question. */
export const assistantQuestionSchema = z.strictObject({
  /** The admin page the person is on, e.g. `/orders`: its topic of the guide goes along. */
  page: z
    .string()
    .max(200)
    .regex(/^\/[\w/-]*$/),
  messages: z
    .array(assistantMessageSchema)
    .min(1)
    .max(ASSISTANT_MESSAGES_MAX)
    .refine(
      (messages) =>
        messages.length % 2 === 1 &&
        messages.every(({ role }, index) => role === (index % 2 === 0 ? 'user' : 'assistant')),
      'Expected question, answer, …, question',
    ),
});

export type AssistantQuestion = z.infer<typeof assistantQuestionSchema>;

/**
 * How an answer ended: `complete`; `cut_off` (too long); `refused` (the model declined);
 * `unavailable` (the service failed, perhaps after a part of the answer).
 */
export const assistantEndSchema = z.enum(['complete', 'cut_off', 'refused', 'unavailable']);

export type AssistantEnd = z.infer<typeof assistantEndSchema>;

/** A request to the developer: something the shop should be able to do, or something broken. */
export const requestKindSchema = z.enum(['idea', 'problem']);

export type RequestKind = z.infer<typeof requestKindSchema>;

export const REQUEST_TITLE_MAX = 120;
export const REQUEST_TEXT_MAX = 3000;
export const REQUEST_ENGLISH_MAX = 1000;
/** Every question of one conversation fits. */
export const REQUEST_ORIGINAL_MAX = 7000;

/** What the helper drafts. Nothing is sent until an administrator has read it and pressed send. */
export const requestDraftSchema = z.strictObject({
  kind: requestKindSchema,
  title: lineTextSchema(REQUEST_TITLE_MAX),
  text: longTextSchema(REQUEST_TEXT_MAX),
  /** A short English version for the developer. */
  english: longTextSchema(REQUEST_ENGLISH_MAX),
});

export type RequestDraft = z.infer<typeof requestDraftSchema>;

/** `POST /admin/assistant/requests`: the draft as the administrator approved it. */
export const sendRequestSchema = requestDraftSchema.extend({
  /** Left out once the administrator changed the text: it may still have what they removed. */
  english: requestDraftSchema.shape.english.optional(),
  /** What the administrator wrote in the chat, only if they chose to add it. */
  original: longTextSchema(REQUEST_ORIGINAL_MAX).optional(),
});

export type SendRequest = z.infer<typeof sendRequestSchema>;

export const sentRequestSchema = z.object({ number: z.int().positive(), url: httpUrlSchema });

export type SentRequest = z.infer<typeof sentRequestSchema>;

/**
 * One line of the streamed answer: a piece of its text, a drafted request, or, last of all, how
 * it ended.
 */
export const assistantEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('draft'), draft: requestDraftSchema }),
  z.object({ type: z.literal('end'), reason: assistantEndSchema }),
]);

export type AssistantEvent = z.infer<typeof assistantEventSchema>;

/** The answer as it is written: one JSON `AssistantEvent` a line, not one JSON document. */
export const assistantAnswerSchema = z
  .custom<AsyncIterable<unknown>>(
    (value) => typeof value === 'object' && value !== null && Symbol.asyncIterator in value,
  )
  .meta({ override: { type: 'string' } });
