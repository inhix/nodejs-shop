import { notFound } from 'next/navigation';

/**
 * Catches URLs that match no page, so the localized `not-found.tsx` renders inside the layout
 * (with the header and the right language) instead of Next's bare default 404.
 */
export default function CatchAllPage(): never {
  notFound();
}
