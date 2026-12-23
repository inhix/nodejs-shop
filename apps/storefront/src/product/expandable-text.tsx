'use client';

import { cn } from '@shop/ui';
import { ChevronDown } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState } from 'react';

/** About four lines of the description (16 px at 1.6). */
const COLLAPSED_HEIGHT_PX = 104;

/**
 * A product's description (owner, #383): whole as the server sends it, so it reads without
 * scripts; in the browser a text longer than about four lines folds to them, faded, with
 * "Читати повністю" and "Згорнути". Paragraphs are the text's blank-line breaks.
 */
export function ExpandableText({ text }: { text: string }) {
  const t = useTranslations('Product.description');
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);

  // Measured, and measured again when the width changes (a turned phone, a resized window).
  useEffect(() => {
    const element = box.current;
    if (element === null) return;
    const observer = new ResizeObserver(() => {
      setLong(element.scrollHeight > COLLAPSED_HEIGHT_PX + 24);
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [text]);

  const folded = long && !open;
  return (
    <div className="flex flex-col items-start gap-2">
      <div
        id={id}
        ref={box}
        className={cn('relative w-full overflow-hidden', folded && 'max-h-[104px]')}
      >
        {text.split(/\n\s*\n/).map((paragraph, index) => (
          <p key={index} className="mb-3 whitespace-pre-line leading-relaxed last:mb-0">
            {paragraph}
          </p>
        ))}
        {folded && (
          <div
            aria-hidden="true"
            className="absolute inset-x-0 bottom-0 h-14 bg-gradient-to-b from-transparent to-background"
          />
        )}
      </div>
      {long && (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => {
            setOpen(!open);
          }}
          className="inline-flex h-11 items-center gap-1.5 font-semibold underline underline-offset-4"
        >
          {open ? t('less') : t('more')}
          <ChevronDown aria-hidden="true" className={cn('size-4', open && 'rotate-180')} />
        </button>
      )}
    </div>
  );
}
