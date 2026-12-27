'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useRef } from 'react';

import type { PAGE_STEPS, VisitReport } from './visit';

/** Sent beside whatever the page does; a visit that cannot be counted is nobody's problem. */
function report(visit: VisitReport): void {
  fetch('/api/visits', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(visit),
    keepalive: true,
  }).catch(() => undefined);
}

const CAMPAIGN_MARKS = ['utm_source', 'utm_medium', 'utm_campaign'] as const;

/** The marks of an advertising link, from the address the visit started with. */
function campaign(): Record<string, string> | undefined {
  const query = new URLSearchParams(window.location.search);
  const marks = CAMPAIGN_MARKS.flatMap((mark) => {
    const value = query.get(mark)?.slice(0, 100);
    return value ? [[mark, value] as const] : [];
  });
  return marks.length === 0 ? undefined : Object.fromEntries(marks);
}

/**
 * Counts every page a visitor opens (#676). Only the path is sent: a search, an order's link from an
 * email and the page's title stay in the browser.
 */
export function VisitCounter() {
  const path = usePathname();
  const counted = useRef<string>(undefined);
  useEffect(() => {
    if (counted.current === path) return;
    const first = counted.current === undefined;
    counted.current = path;
    const marks = first ? campaign() : undefined;
    report({
      kind: 'page',
      path,
      ...(first && document.referrer !== '' && { referrer: document.referrer.slice(0, 2000) }),
      ...(marks && { campaign: marks }),
    });
  }, [path]);
  return null;
}

/** Counts that this page is a step to an order, once for each `of`. */
export function StepCounter({ step, of = '' }: { step: (typeof PAGE_STEPS)[number]; of?: string }) {
  const counted = useRef<string>(undefined);
  useEffect(() => {
    if (counted.current === of) return;
    counted.current = of;
    report({ kind: 'step', step });
  }, [step, of]);
  return null;
}
