'use client';

import type { StoreSuggestions } from '@shop/contracts';
import { useLocale } from 'next-intl';
import { useEffect, useState } from 'react';

import { fetchJson } from '../fetch-json';
import type { Suggested } from './search-items';

/** From this many characters, as the API's contract asks (#395, decision 2). */
const MIN_QUERY = 2;
const TYPING_PAUSE_MS = 200;

/**
 * The API's suggestions for what is typed, asked after a short pause while the panel is open.
 * The last answer stays until the next one, so the panel does not flicker; `searchItems` decides
 * whether it still fits the text. An error or too many requests leaves none.
 */
export function useSuggestions(text: string, open: boolean): Suggested | null {
  const locale = useLocale();
  const [suggested, setSuggested] = useState<Suggested | null>(null);
  const term = text.trim();
  useEffect(() => {
    if (!open || term.length < MIN_QUERY) return undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const url = `/api/suggestions?q=${encodeURIComponent(term)}&locale=${locale}`;
      void fetchJson<StoreSuggestions>(url, controller.signal).then((answer) => {
        if (controller.signal.aborted) return;
        setSuggested(answer === null ? null : { ...answer, term });
      });
    }, TYPING_PAUSE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [term, open, locale]);
  return suggested;
}
