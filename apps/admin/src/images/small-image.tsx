import { cn } from '@shop/ui';
import Image from 'next/image';

/**
 * A square photo beside the name of what it shows, so its alt text is empty; a plain cream square
 * when there is none. Shown as stored (`unoptimized`): Next's optimizer would need the media host
 * at build time (ADR 0027).
 */
export function SmallImage({ src, className }: { src: string | null; className: string }) {
  return (
    <span className={cn('relative block shrink-0 overflow-hidden border bg-muted', className)}>
      {src !== null && <Image src={src} alt="" fill unoptimized className="object-cover" />}
    </span>
  );
}
