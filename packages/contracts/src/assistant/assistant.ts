import { z } from 'zod';

import { longTextSchema } from '../common/text.js';

/** `GET /admin/assistant`: whether the helper is set up, so the admin knows to show it (#549). */
export const assistantStatusSchema = z.object({ available: z.boolean() });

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

/** One line of the streamed answer: a piece of its text, or, last of all, how it ended. */
export const assistantEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('end'), reason: assistantEndSchema }),
]);

export type AssistantEvent = z.infer<typeof assistantEventSchema>;

/** The answer as it is written: one JSON `AssistantEvent` a line, not one JSON document. */
export const assistantAnswerSchema = z
  .custom<AsyncIterable<unknown>>(
    (value) => typeof value === 'object' && value !== null && Symbol.asyncIterator in value,
  )
  .meta({ override: { type: 'string' } });
