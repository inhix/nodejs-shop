import type { PhotoCopy } from '@shop/contracts';
import { cn, Photo } from '@shop/ui';

/**
 * A square photo beside the name of what it shows, so its alt text is empty; a plain cream square
 * when there is none.
 */
export function SmallImage({
  url,
  copies,
  drawnWidth,
  className,
}: {
  url: string | null;
  copies: readonly PhotoCopy[];
  drawnWidth: string;
  className: string;
}) {
  return (
    <span className={cn('relative block shrink-0 overflow-hidden border bg-muted', className)}>
      {url !== null && <Photo url={url} copies={copies} drawnWidth={drawnWidth} alt="" />}
    </span>
  );
}
