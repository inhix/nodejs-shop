'use client';

import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';

import { HEADER_SHOWN, nextPosition } from './header-position';

/**
 * Keeps the header on the screen, with the shop's line of information above it (#735). From 768 px it always stays; on phones, where it is two
 * rows tall, it hides on the way down and comes back on the way up, or when the keyboard's focus
 * is in it. Without JavaScript it stays there too.
 *
 * It moves by `top`, not by a transform: the search's full-screen panel is `fixed` inside it, and
 * a transformed parent would hold the panel to the header instead of the screen.
 */
export function StickyHeader({ line, children }: { line: ReactNode; children: ReactNode }) {
  const header = useRef<HTMLDivElement>(null);
  /** How far above the screen the header waits: its height while hidden. */
  const [above, setAbove] = useState(0);

  useEffect(() => {
    let position = HEADER_SHOWN;
    const follow = () => {
      const end = document.documentElement.scrollHeight - window.innerHeight;
      position = nextPosition(position, window.scrollY, end);
      setAbove(position.hidden ? (header.current?.offsetHeight ?? 0) : 0);
    };
    window.addEventListener('scroll', follow, { passive: true });
    return () => {
      window.removeEventListener('scroll', follow);
    };
  }, []);

  // How tall it is depends on the line and on how it wraps. What stops below it reads this.
  useEffect(() => {
    const { current } = header;
    if (current === null) return;
    const observer = new ResizeObserver(() => {
      const height = `${String(current.offsetHeight)}px`;
      document.documentElement.style.setProperty('--header-height', height);
    });
    observer.observe(current);
    return () => {
      observer.disconnect();
    };
  }, []);

  return (
    <div
      ref={header}
      style={{ '--header-top': `${String(-above)}px` } as CSSProperties}
      // Over the product page's buy bar (z-40), under dialogs (z-50).
      className="sticky top-0 z-45 max-md:top-(--header-top) max-md:has-focus-visible:top-0 max-md:motion-safe:transition-[top] max-md:motion-safe:duration-200 print:static"
    >
      {line}
      <header className="border-b border-foreground bg-background">{children}</header>
    </div>
  );
}
