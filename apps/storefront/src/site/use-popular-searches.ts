'use client';

import type { StorePopularSearches } from '@shop/contracts';
import { useLocale } from 'next-intl';
import { useEffect, useState } from 'react';

import { fetchJson } from '../fetch-json';

/**
 * "Часто шукають" (#395), loaded when the panel first opens. Until then, or when it fails, there
 * are none and the panel does without; the next opening tries again.
 */
export function usePopularSearches(open: boolean): readonly string[] {
  const locale = useLocale();
  const [popular, setPopular] = useState<readonly string[] | null>(null);
  const needed = open && popular === null;
  useEffect(() => {
    if (!needed) return undefined;
    const controller = new AbortController();
    void fetchJson<StorePopularSearches>(
      `/api/popular-searches?locale=${locale}`,
      controller.signal,
    ).then((answer) => {
      if (!controller.signal.aborted && answer !== null) setPopular(answer.items);
    });
    return () => {
      controller.abort();
    };
  }, [needed, locale]);
  return popular ?? [];
}
