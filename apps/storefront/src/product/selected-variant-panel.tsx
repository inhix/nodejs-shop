'use client';

import type { ComponentProps } from 'react';
import { useSearchParams } from 'next/navigation';

import { PurchasePanel } from './purchase-panel';
import { VARIANT_PARAM } from './select-variant';

/**
 * The purchase panel for the variant in `?variant=`. The query is read in the browser, so the
 * page itself stays one cached render per product and language (ISR); the page wraps this in
 * `<Suspense>` with the default variant's panel as the server-rendered fallback.
 */
export function SelectedVariantPanel(
  props: Omit<ComponentProps<typeof PurchasePanel>, 'requestedVariantId'>,
) {
  const requestedVariantId = useSearchParams().get(VARIANT_PARAM);
  return <PurchasePanel {...props} requestedVariantId={requestedVariantId} />;
}
