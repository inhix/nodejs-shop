'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { messagesFor, refusalOf } from './conversation';
import type { Exchange } from './conversation';
import { readAnswer } from './read-answer';

/** The conversation with the helper. It lives in this tab only and is gone after a reload. */
export function useAssistant(page: string) {
  const [exchanges, setExchanges] = useState<readonly Exchange[]>([]);
  const asking = useRef<AbortController | null>(null);
  const busy = exchanges.at(-1)?.end === null;

  useEffect(() => () => asking.current?.abort(), []);

  const ask = useCallback(
    async (question: string) => {
      const abort = new AbortController();
      asking.current = abort;
      const messages = messagesFor(exchanges, question);
      setExchanges((all) => [...all, { question, answer: '', end: null }]);
      const change = (update: (exchange: Exchange) => Exchange) => {
        // After "new conversation" the last exchange is another one.
        if (abort.signal.aborted) return;
        setExchanges((all) => all.map((one, at) => (at === all.length - 1 ? update(one) : one)));
      };
      const end = await send({ page, messages }, abort.signal, (piece) => {
        change((exchange) => ({ ...exchange, answer: exchange.answer + piece }));
      });
      change((exchange) => ({ ...exchange, end }));
    },
    [exchanges, page],
  );

  const restart = useCallback(() => {
    asking.current?.abort();
    setExchanges([]);
  }, []);

  return { exchanges, busy, ask, restart };
}

async function send(
  question: { page: string; messages: ReturnType<typeof messagesFor> },
  signal: AbortSignal,
  onText: (piece: string) => void,
): Promise<NonNullable<Exchange['end']>> {
  try {
    const response = await fetch('/api/assistant', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(question),
      signal,
      // An ended session answers with the sign-in page, which is no answer.
      redirect: 'manual',
    });
    if (response.type === 'opaqueredirect') return 'signed_out';
    if (!response.ok || response.body === null) return refusalOf(response.status);
    return await readAnswer(response.body, onText);
  } catch {
    return 'unavailable';
  }
}
