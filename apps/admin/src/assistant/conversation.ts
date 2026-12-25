import type { AssistantEnd, AssistantMessage, RequestDraft, SentRequest } from '@shop/contracts';
import { ASSISTANT_MESSAGES_MAX } from '@shop/contracts';

/** Why there is no whole answer: how it ended, or why the question was not taken. */
export type AnswerProblem = Exclude<AssistantEnd, 'complete'> | 'limit' | 'signed_out';

/** Why a request was not sent. After `maybe` it may have been: sending again could double it. */
export type RequestProblem = 'maybe' | 'not_sent' | 'limit' | 'signed_out' | 'invalid';

/** A request to the developer the helper drafted, with the administrator's changes. */
export interface DraftedRequest {
  readonly draft: RequestDraft;
  /** What the administrator wrote in the chat; empty when they removed it. */
  readonly original: string;
  readonly state: 'draft' | 'sending' | RequestProblem | SentRequest;
}

export interface Exchange {
  readonly question: string;
  readonly answer: string;
  /** `null` while it is being written. */
  readonly end: 'complete' | AnswerProblem | null;
  readonly request?: DraftedRequest;
}

/**
 * What goes to the API: the latest whole exchanges, then the question. An exchange without a
 * whole answer is left out, so one failure does not confuse the next answer.
 */
export function messagesFor(exchanges: readonly Exchange[], question: string): AssistantMessage[] {
  const said = exchanges
    .map((exchange) => ({ ...exchange, answer: answerOf(exchange) }))
    .filter(({ end, answer }) => end === 'complete' && answer !== '')
    .slice(-(ASSISTANT_MESSAGES_MAX - 1) / 2)
    .flatMap((exchange): AssistantMessage[] => [
      { role: 'user', text: exchange.question },
      { role: 'assistant', text: exchange.answer },
    ]);
  return [...said, { role: 'user', text: question }];
}

/** With the draft as it is now, so the helper can change it when asked to. */
function answerOf({ answer, request }: Exchange): string {
  if (request === undefined) return answer.trim();
  const { draft, state } = request;
  const sent = typeof state === 'object' ? 'sent by the administrator' : 'not sent';
  return `${answer.trim()}\n\n[draft_request, ${sent}]\n${draft.title}\n${draft.text}`.trim();
}

/** What the administrator said, for the developer to read in their own words. */
export function originalOf(messages: readonly AssistantMessage[]): string {
  return messages
    .filter(({ role }) => role === 'user')
    .map(({ text }) => text)
    .join('\n');
}

/** Why the API did not send the request. */
export function requestProblemOf(status: number, code: string): RequestProblem {
  if (status === 429) return 'limit';
  if (status === 401 || status === 403) return 'signed_out';
  if (status === 400) return 'invalid';
  return code === 'request_not_sent' || code === 'requests_not_configured' ? 'not_sent' : 'maybe';
}

/** Why the API did not take the question. */
export function refusalOf(status: number): AnswerProblem {
  if (status === 429) return 'limit';
  return status === 401 || status === 403 ? 'signed_out' : 'unavailable';
}
