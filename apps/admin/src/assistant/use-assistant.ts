'use client';

import { sendRequestSchema, sentRequestSchema } from '@shop/contracts';
import type { AssistantMessage, RequestDraft } from '@shop/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';

import { messagesFor, originalOf, refusalOf, requestProblemOf } from './conversation';
import type { DraftedRequest, Exchange } from './conversation';
import { readAnswer } from './read-answer';

/** The conversation with the helper. It lives in this tab only and is gone after a reload. */
export function useAssistant(page: string) {
  const [exchanges, setExchanges] = useState<readonly Exchange[]>([]);
  /** The running answer; replaced by "new conversation", so late results are dropped. */
  const talk = useRef(new AbortController());
  const busy = exchanges.at(-1)?.end === null;

  useEffect(
    () => () => {
      talk.current.abort();
    },
    [],
  );

  /** Changes one exchange, unless its conversation is over. */
  const change = useCallback(
    (at: number, signal: AbortSignal, update: (exchange: Exchange) => Exchange) => {
      if (signal.aborted) return;
      setExchanges((all) => all.map((one, index) => (index === at ? update(one) : one)));
    },
    [],
  );

  const ask = useCallback(
    async (question: string) => {
      // Aborted already when React runs effects twice in development.
      if (talk.current.signal.aborted) talk.current = new AbortController();
      const { signal } = talk.current;
      const at = exchanges.length;
      const messages = messagesFor(exchanges, question);
      setExchanges((all) => [...all, { question, answer: '', end: null }]);
      const end = await send({ page, messages }, signal, {
        onText: (piece) => {
          change(at, signal, (exchange) => ({ ...exchange, answer: exchange.answer + piece }));
        },
        onDraft: (draft) => {
          const request = { draft, original: originalOf(messages), state: 'draft' } as const;
          change(at, signal, (exchange) => ({ ...exchange, request }));
        },
      });
      change(at, signal, (exchange) => ({ ...exchange, end }));
    },
    [exchanges, page, change],
  );

  const changeRequest = useCallback(
    (at: number, request: DraftedRequest) => {
      change(at, talk.current.signal, (exchange) => ({ ...exchange, request }));
    },
    [change],
  );

  /** Only the administrator's button calls this. */
  const sendRequest = useCallback(
    async (at: number, request: DraftedRequest) => {
      const { signal } = talk.current;
      const show = (state: DraftedRequest['state']) => {
        change(at, signal, (exchange) => ({ ...exchange, request: { ...request, state } }));
      };
      show('sending');
      show(await sendToDeveloper(request));
    },
    [change],
  );

  const restart = useCallback(() => {
    talk.current.abort();
    talk.current = new AbortController();
    setExchanges([]);
  }, []);

  return { exchanges, busy, ask, restart, changeRequest, sendRequest };
}

async function send(
  question: { page: string; messages: AssistantMessage[] },
  signal: AbortSignal,
  { onText, onDraft }: { onText: (piece: string) => void; onDraft: (draft: RequestDraft) => void },
): Promise<NonNullable<Exchange['end']>> {
  try {
    const response = await post('/api/assistant', question, signal);
    if (response.type === 'opaqueredirect') return 'signed_out';
    if (!response.ok || response.body === null) return refusalOf(response.status);
    return await readAnswer(response.body, onText, onDraft);
  } catch {
    return 'unavailable';
  }
}

/** Not aborted with the conversation: the request may be on its way already. */
async function sendToDeveloper({
  draft,
  original,
}: DraftedRequest): Promise<DraftedRequest['state']> {
  const request = sendRequestSchema.safeParse({
    ...draft,
    original: original.trim() === '' ? undefined : original,
  });
  if (!request.success) return 'invalid';
  try {
    const response = await post('/api/assistant/requests', request.data);
    if (response.type === 'opaqueredirect') return 'signed_out';
    const answer = (await response.json()) as { code?: string };
    if (!response.ok) return requestProblemOf(response.status, answer.code ?? '');
    return sentRequestSchema.parse(answer);
  } catch {
    return 'maybe';
  }
}

function post(path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  return fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: signal ?? null,
    // An ended session answers with the sign-in page, which is no answer.
    redirect: 'manual',
  });
}
