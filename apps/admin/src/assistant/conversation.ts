import type {
  AssistantEnd,
  AssistantMessage,
  RequestDraft,
  SendRequest,
  SentRequest,
} from '@shop/contracts';
import { ASSISTANT_MESSAGES_MAX, withoutInvisible } from '@shop/contracts';

/** Why there is no whole answer: how it ended, or why the question was not taken. */
export type AnswerProblem = Exclude<AssistantEnd, 'complete'> | 'limit' | 'signed_out';

/** Why a request was not sent. After `maybe` it may have been: sending again could double it. */
export type RequestProblem = 'maybe' | 'not_sent' | 'limit' | 'signed_out' | 'invalid';

/** A request to the developer the helper drafted, with the administrator's changes. */
export interface DraftedRequest {
  readonly draft: RequestDraft;
  /** The text is no longer what the helper translated, so the English version stays behind. */
  readonly edited: boolean;
  /** What the administrator wrote in the chat. */
  readonly original: string;
  /** Only their own tick sends those words: they may name a customer (#573). */
  readonly withOriginal: boolean;
  /** GitHub did not answer once: it may have this request, or an earlier version of it. */
  readonly maybeSent: boolean;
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
      { role: 'assistant', text: withoutInvisible(exchange.answer) },
    ]);
  return [...said, { role: 'user', text: question }];
}

/** With the draft as it is now, so the helper can change it when asked to. */
function answerOf({ answer, request }: Exchange): string {
  if (request === undefined) return answer.trim();
  const { draft, state, maybeSent } = request;
  const sent =
    typeof state === 'object'
      ? 'sent by the administrator'
      : maybeSent
        ? 'may have been sent already'
        : 'not sent';
  return `${answer.trim()}\n\n[draft_request, ${sent}]\n${draft.title}\n${draft.text}`.trim();
}

/** What the administrator said, for the developer to read in their own words. */
export function originalOf(messages: readonly AssistantMessage[]): string {
  return messages
    .filter(({ role }) => role === 'user')
    .map(({ text }) => text)
    .join('\n');
}

/** A new draft in an answer: the warning about the one before it still holds. */
export function drafted(
  draft: RequestDraft,
  messages: readonly AssistantMessage[],
  before: readonly Exchange[],
): DraftedRequest {
  const last = before.findLast(({ request }) => request !== undefined)?.request;
  return {
    draft,
    edited: false,
    original: originalOf(messages),
    withOriginal: false,
    maybeSent: last !== undefined && typeof last.state !== 'object' && last.maybeSent,
    state: 'draft',
  };
}

/** The request after the administrator changed something in it. */
export function changed(request: DraftedRequest, part: Partial<RequestDraft>): DraftedRequest {
  const edited = request.edited || part.title !== undefined || part.text !== undefined;
  return { ...request, draft: { ...request.draft, ...part }, edited, state: 'draft' };
}

/** What the developer gets: only what the form shows. */
export function toSend({ draft, edited, original, withOriginal }: DraftedRequest): SendRequest {
  const { kind, title, text, english } = draft;
  const words = withoutInvisible(original).trim();
  return {
    kind,
    title: withoutInvisible(title),
    text: withoutInvisible(text),
    ...(!edited && english.trim() !== '' && { english: withoutInvisible(english) }),
    ...(withOriginal && words !== '' && { original: words }),
  };
}

const PHONE = /(?<!\d)(?:\+?38[\s-]?)?\(?0\d{2}\)?(?:[\s-]?\d){7}(?!\d)/;
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;

/** Whether what would be sent seems to have a phone number or an email address in it. */
export function hasContacts(request: DraftedRequest): boolean {
  return Object.values(toSend(request)).some((text) => PHONE.test(text) || EMAIL.test(text));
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
