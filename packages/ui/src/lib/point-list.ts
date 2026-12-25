import type { PickupPoint, PickupPointKind } from '@shop/contracts';

export type KindFilter = 'all' | PickupPointKind;

export interface PointsPage {
  readonly items: readonly PickupPoint[];
  readonly nextCursor: string | null;
}

/** The pickup-point list: what is asked for, and what has arrived. */
export interface PointListState {
  readonly filter: string;
  readonly kindFilter: KindFilter;
  /** The page asked for; `null` for the first. */
  readonly cursor: string | null;
  /**
   * Counts requests. The list asks the API whenever this changes: the same filter or page asked
   * for again is a new request too, or the list would wait for an answer forever (#430 P5).
   */
  readonly request: number;
  readonly loading: boolean;
  readonly failed: boolean;
  readonly pages: PointsPage | null;
}

export type PointListAction =
  | { readonly kind: 'search'; readonly filter?: string; readonly kindFilter?: KindFilter }
  /** The next page, or the failed request again. */
  | { readonly kind: 'next' }
  /** The answer to a request, `null` when it failed. */
  | { readonly kind: 'answer'; readonly request: number; readonly page: PointsPage | null };

export const FIRST_POINTS: PointListState = {
  filter: '',
  kindFilter: 'all',
  cursor: null,
  request: 0,
  loading: true,
  failed: false,
  pages: null,
};

export function pointList(state: PointListState, action: PointListAction): PointListState {
  switch (action.kind) {
    case 'search':
      return {
        ...state,
        filter: action.filter ?? state.filter,
        kindFilter: action.kindFilter ?? state.kindFilter,
        cursor: null,
        request: state.request + 1,
        loading: true,
      };
    case 'next':
      return {
        ...state,
        cursor: state.failed ? state.cursor : (state.pages?.nextCursor ?? null),
        request: state.request + 1,
        loading: true,
      };
    case 'answer': {
      if (action.request !== state.request) return state;
      if (action.page === null) return { ...state, loading: false, failed: true };
      const shown = state.cursor === null ? [] : (state.pages?.items ?? []);
      return {
        ...state,
        loading: false,
        failed: false,
        pages: {
          items: [...shown, ...action.page.items],
          nextCursor: action.page.nextCursor,
        },
      };
    }
  }
}

const POINT_PAGE = 20;

/** One page of a city's points, from the app's own `/api/delivery/points`. */
export function pointsUrl(
  cityId: string,
  { filter, kindFilter, cursor }: Pick<PointListState, 'filter' | 'kindFilter' | 'cursor'>,
  branchesOnly: boolean,
): string {
  const query = new URLSearchParams({ cityId, limit: String(POINT_PAGE) });
  const term = filter.trim();
  if (term !== '') query.set('q', term);
  if (branchesOnly) query.set('cod', 'true');
  else if (kindFilter !== 'all') query.set('kind', kindFilter);
  if (cursor !== null) query.set('cursor', cursor);
  return `/api/delivery/points?${query.toString()}`;
}
