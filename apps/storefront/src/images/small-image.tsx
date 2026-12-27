import type { PhotoCopy } from '@shop/contracts';
import { cn, Photo } from '@shop/ui';

/**
 * A small square photo beside the name of a category or product (#392, #395), so its alt text is
 * empty; a plain cream square when there is none.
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
    <span className={cn('relative shrink-0 overflow-hidden border bg-muted', className)}>
      {url !== null && <Photo url={url} copies={copies} drawnWidth={drawnWidth} alt="" />}
    </span>
  );
}
