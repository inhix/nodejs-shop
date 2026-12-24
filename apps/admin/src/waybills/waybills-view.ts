import { WAYBILL_FILTERS } from '@shop/contracts';
import type { WaybillFilter } from '@shop/contracts';

/** As many as one bulk request takes (#439). */
export const PAGE_SIZE = 50;

/** What the waybills page shows, as its address says. */
export interface WaybillsView {
  readonly view: WaybillFilter;
  readonly cursor?: string;
}

/** Reads the page's address; a value that makes no sense is left out, never an error. */
export function parseWaybillsView(
  params: Readonly<Record<string, string | string[] | undefined>>,
): WaybillsView {
  const view = WAYBILL_FILTERS.find((filter) => filter === params.view) ?? 'none';
  const { cursor } = params;
  return typeof cursor === 'string' && /^[A-Za-z0-9_-]{1,512}$/.test(cursor)
    ? { view, cursor }
    : { view };
}

/** The page's address for a view; `parseWaybillsView` reads it back. */
export function waybillsHref({ view, cursor }: WaybillsView): string {
  const params = new URLSearchParams({
    ...(view !== 'none' && { view }),
    ...(cursor !== undefined && { cursor }),
  });
  const query = params.toString();
  return query === '' ? '/waybills' : `/waybills?${query}`;
}
