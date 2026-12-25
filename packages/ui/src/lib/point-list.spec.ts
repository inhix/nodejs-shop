import type { PickupPoint } from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import { FIRST_POINTS, pointList, pointsUrl } from './point-list.js';
import type { PointListAction, PointListState } from './point-list.js';

const point = (id: string) => ({ id }) as PickupPoint;
const page = (ids: string[], nextCursor: string | null) => ({
  items: ids.map(point),
  nextCursor,
});
const run = (state: PointListState, ...actions: PointListAction[]) =>
  actions.reduce(pointList, state);
/** The answer to the request now waited for. */
const answered = (state: PointListState, answer: ReturnType<typeof page> | null) =>
  pointList(state, { kind: 'answer', request: state.request, page: answer });
const ids = (state: PointListState) => state.pages?.items.map((item) => item.id);

describe('pointList', () => {
  const first = answered(FIRST_POINTS, page(['1', '2'], 'c1'));

  it('adds the next page to the first', () => {
    const more = run(first, { kind: 'next' });
    expect(more).toMatchObject({ cursor: 'c1', loading: true });
    const both = answered(more, page(['3'], null));
    expect(ids(both)).toEqual(['1', '2', '3']);
    expect(both).toMatchObject({ loading: false, failed: false });
  });

  // The list waited for an answer to a request that was never made (#430 P5).
  it('makes a new request whenever it starts waiting', () => {
    const repeats: [PointListState, PointListAction][] = [
      [first, { kind: 'search', kindFilter: 'all' }],
      [first, { kind: 'search', filter: '' }],
      [answered(run(first, { kind: 'next' }), null), { kind: 'next' }],
      [answered(FIRST_POINTS, null), { kind: 'next' }],
    ];
    for (const [before, action] of repeats) {
      const after = run(before, action);
      expect(after.loading).toBe(true);
      expect(after.request).toBeGreaterThan(before.request);
    }
  });

  it('asks for the failed page again, and keeps the points already shown', () => {
    const failed = answered(run(first, { kind: 'next' }), null);
    expect(failed).toMatchObject({ failed: true, loading: false });
    expect(ids(failed)).toEqual(['1', '2']);
    const again = run(failed, { kind: 'next' });
    expect(again.cursor).toBe('c1');
    expect(ids(answered(again, page(['3'], null)))).toEqual(['1', '2', '3']);
  });

  it('repeats a failed search, not the next page of the one before it', () => {
    const failed = answered(run(first, { kind: 'search', filter: 'Шевченка' }), null);
    expect(run(failed, { kind: 'next' })).toMatchObject({ filter: 'Шевченка', cursor: null });
  });

  it('starts a new filter from the first page', () => {
    const second = answered(run(first, { kind: 'next' }), page(['3'], 'c2'));
    const lockers = run(second, { kind: 'search', kindFilter: 'locker' });
    expect(lockers).toMatchObject({ kindFilter: 'locker', cursor: null });
    expect(ids(answered(lockers, page(['9'], null)))).toEqual(['9']);
  });

  it('ignores an answer to an earlier request', () => {
    const lockers = run(first, { kind: 'search', kindFilter: 'locker' });
    const late: PointListAction = {
      kind: 'answer',
      request: first.request,
      page: page(['7'], null),
    };
    expect(run(lockers, late)).toBe(lockers);
  });
});

describe('pointsUrl', () => {
  const asked = { filter: ' 135 ', kindFilter: 'locker' as const, cursor: 'next' };

  it('asks for the filter, the kind and the page', () => {
    expect(pointsUrl('c1', FIRST_POINTS, false)).toBe('/api/delivery/points?cityId=c1&limit=20');
    expect(pointsUrl('c1', asked, false)).toBe(
      '/api/delivery/points?cityId=c1&limit=20&q=135&kind=locker&cursor=next',
    );
  });

  it('asks for branches only when lockers cannot be used, whatever the kind', () => {
    expect(pointsUrl('c1', asked, true)).toBe(
      '/api/delivery/points?cityId=c1&limit=20&q=135&cod=true&cursor=next',
    );
  });
});
