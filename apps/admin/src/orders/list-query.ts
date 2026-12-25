import { ORDER_PROBLEM_FILTERS, ORDER_STATUSES, PAYMENT_METHODS } from '@shop/contracts';
import type { OrderProblemFilter, OrderStatus, PaymentMethod } from '@shop/contracts';

import { isDay, startOfKyivDay } from './kyiv-day';

/** Orders waiting for staff: to pack, being packed, or with money to give back (#418, Q1). */
export const NEEDS_ACTION: readonly OrderStatus[] = [
  'paid',
  'confirmed',
  'fulfilling',
  'refund_pending',
];

export const PAGE_SIZE = 40;

/** What the orders page shows, as its address says. */
export interface OrdersView {
  readonly view: 'action' | 'all';
  readonly status?: OrderStatus;
  readonly method?: PaymentMethod;
  /** Money trouble, from the overview's counts (#493); always among all orders. */
  readonly problem?: OrderProblemFilter;
  /** Kyiv days, `YYYY-MM-DD`, both included. */
  readonly from?: string;
  readonly to?: string;
  /** An exact order number, phone or email. */
  readonly q?: string;
  readonly cursor?: string;
}

type SearchParams = Readonly<Record<string, string | string[] | undefined>>;

/**
 * Reads the page's address. A value that makes no sense (typed by hand, an old link) is left out,
 * never an error. A search looks through every order, whichever view it was typed in: staff
 * search for finished orders too.
 */
export function parseOrdersView(params: SearchParams): OrdersView {
  const text = (name: string): string | undefined => {
    const value = params[name];
    const trimmed = typeof value === 'string' ? value.trim() : '';
    return trimmed === '' ? undefined : trimmed;
  };
  const day = (name: string) => {
    const value = text(name);
    return value !== undefined && isDay(value) ? value : undefined;
  };
  const typed = text('q');
  const q = typed !== undefined && typed.length <= 254 ? typed : undefined;
  const problem = ORDER_PROBLEM_FILTERS.find((option) => option === text('problem'));
  const view =
    q !== undefined || problem !== undefined || text('view') === 'all' ? 'all' : 'action';
  const status = statusOptions(view).find((option) => option === text('status'));
  const method = PAYMENT_METHODS.find((option) => option === text('method'));
  const from = day('from');
  const to = day('to');
  const page = text('cursor');
  const cursor = page !== undefined && /^[A-Za-z0-9_-]{1,512}$/.test(page) ? page : undefined;
  return {
    view,
    ...(status !== undefined && { status }),
    ...(method !== undefined && { method }),
    ...(problem !== undefined && { problem }),
    ...(from !== undefined && { from }),
    ...(to !== undefined && { to }),
    ...(q !== undefined && { q }),
    ...(cursor !== undefined && { cursor }),
  };
}

/** The statuses a view can be narrowed to. */
export function statusOptions(view: OrdersView['view']): readonly OrderStatus[] {
  return view === 'action' ? NEEDS_ACTION : ORDER_STATUSES;
}

/** Whether staff narrowed the list, so an empty one means "nothing found". */
export function isFiltered({ status, method, problem, from, to, q }: OrdersView): boolean {
  return [status, method, problem, from, to, q].some((value) => value !== undefined);
}

/** `GET /admin/orders`' query for the view. */
export function toApiQuery(view: OrdersView) {
  const statuses =
    view.status !== undefined ? [view.status] : view.view === 'action' ? NEEDS_ACTION : undefined;
  return {
    limit: PAGE_SIZE,
    ...(statuses !== undefined && { status: statuses.join(',') }),
    ...(view.method !== undefined && { paymentMethod: view.method }),
    ...(view.problem !== undefined && { problem: view.problem }),
    ...(view.from !== undefined && { placedFrom: startOfKyivDay(view.from) }),
    // The API's end is not included, so the last day ends where the next one starts.
    ...(view.to !== undefined && { placedTo: startOfKyivDay(view.to, 1) }),
    ...(view.q !== undefined && { q: view.q }),
    ...(view.cursor !== undefined && { cursor: view.cursor }),
  };
}

/** The page's address for a view; `parseOrdersView` reads it back. */
export function ordersHref({ view, ...filters }: OrdersView): string {
  const params = new URLSearchParams({ ...(view === 'all' && { view }), ...filters });
  const query = params.toString();
  return query === '' ? '/orders' : `/orders?${query}`;
}

/** An order's page, which leads back to the list it was opened from. */
export function orderHref(id: string, list = '/orders'): string {
  const [, filters] = list.split('?');
  const back = filters === undefined ? '' : `?${new URLSearchParams({ list: filters }).toString()}`;
  return `/orders/${id}${back}`;
}

/** The list an order's address names (`orderHref`); only ever the orders list, whatever it says. */
export function listOf({ list }: SearchParams): string {
  if (typeof list !== 'string') return '/orders';
  return ordersHref(parseOrdersView(Object.fromEntries(new URLSearchParams(list))));
}
