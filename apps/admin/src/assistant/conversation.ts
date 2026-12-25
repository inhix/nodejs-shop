import type { AssistantEnd, AssistantMessage } from '@shop/contracts';
import { ASSISTANT_MESSAGES_MAX } from '@shop/contracts';

/** Why there is no whole answer: how it ended, or why the question was not taken. */
export type AnswerProblem = Exclude<AssistantEnd, 'complete'> | 'limit' | 'signed_out';

export interface Exchange {
  readonly question: string;
  readonly answer: string;
  /** `null` while it is being written. */
  readonly end: 'complete' | AnswerProblem | null;
}

/**
 * What goes to the API: the latest whole exchanges, then the question. An exchange without a
 * whole answer is left out, so one failure does not confuse the next answer.
 */
export function messagesFor(exchanges: readonly Exchange[], question: string): AssistantMessage[] {
  const said = exchanges
    .filter(({ end, answer }) => end === 'complete' && answer.trim() !== '')
    .slice(-(ASSISTANT_MESSAGES_MAX - 1) / 2)
    .flatMap((exchange): AssistantMessage[] => [
      { role: 'user', text: exchange.question },
      { role: 'assistant', text: exchange.answer },
    ]);
  return [...said, { role: 'user', text: question }];
}

/** Why the API did not take the question. */
export function refusalOf(status: number): AnswerProblem {
  if (status === 429) return 'limit';
  return status === 401 || status === 403 ? 'signed_out' : 'unavailable';
}
