'use client';

import { Button } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

/** Copies `text`; browsers allow it on https and localhost only, so it can fail. */
export function CopyButton({ text, label }: { text: string; label: string }) {
  const t = useTranslations('SecondFactor.copy');
  const [result, setResult] = useState<'copied' | 'failed' | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setResult('copied');
    } catch {
      setResult('failed');
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="outline" className="h-10 px-4" onClick={() => void copy()}>
        {label}
      </Button>
      <span aria-live="polite" className="text-sm">
        {result !== null && t(result)}
      </span>
    </div>
  );
}
