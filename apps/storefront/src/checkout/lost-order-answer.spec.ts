import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { appliedDiscount } from './applied-discount';
import { withUnanswered } from './checkout-request';
import { keepingCheckout, keepingPayment } from './lost-order-answer';

const lost = () => Promise.reject(new TypeError('Failed to fetch'));
const money = (amount: number) => ({ amount, currency: 'UAH' });
const KEY = 'checkout-key-0001';

function form(fields: Record<string, string> = {}): FormData {
  const data = new FormData();
  const typed = {
    locale: 'uk',
    lastName: 'Коваль',
    firstName: 'Олена',
    email: 'olena@example.com',
    phone: '0671234567',
    pickupPointId: '01890a5d-ac96-774b-bcce-b302099a8057',
    payment: 'cod',
    expectedAmount: '45000',
    currency: 'UAH',
    ...fields,
  };
  for (const [name, value] of Object.entries(typed)) data.set(name, value);
  return data;
}

describe('an order whose answer is lost on the way to the browser (#771)', () => {
  beforeEach(() => {
    vi.stubGlobal('window', {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps the key and remembers the request, but not one with a mistake', async () => {
    const send = keepingCheckout(lost);
    const mistake = await send({ at: 5, key: KEY }, form({ lastName: '' }));
    expect(mistake).toMatchObject({ key: KEY, formError: 'connection_lost', unanswered: [] });
    const first = await send(mistake, form());
    const second = await send(first, form({ payment: 'card:monobank' }));
    expect(second.key).toBe(KEY);
    expect(second.unanswered).toMatchObject([{ paymentMethod: 'cod' }, { paymentMethod: 'card' }]);
  });

  it('keeps the total confirmed last for a discount, also with a slow clock on the device', async () => {
    const check = {
      at: 100,
      applied: {
        code: 'SUMMER',
        subtotal: money(50_000),
        discount: money(5_000),
        total: money(45_000),
      },
    };
    const confirmed = { code: 'SUMMER', total: money(46_000) };
    const changed = { at: 200, key: KEY, formError: 'price_changed', discount: confirmed };
    const state = await keepingCheckout(lost)(
      changed,
      form({ discountCode: 'SUMMER', expectedAmount: '46000' }),
    );
    expect(state.at).toBe(201);
    expect(appliedDiscount(check, null, state)).toEqual(confirmed);
  });

  it('says so for a payment, with the key it had', async () => {
    expect(await keepingPayment(lost)({ at: 0, key: KEY }, form())).toEqual({
      at: 1,
      key: KEY,
      formError: 'connection_lost',
    });
  });

  it('remembers the latest five, the same one once', async () => {
    const send = keepingCheckout(lost);
    let state = await send({ at: 0, key: KEY }, form());
    for (let press = 0; press < 6; press += 1) state = await send(state, form());
    expect(state.unanswered).toHaveLength(1);
    const [body] = state.unanswered ?? [];
    if (body === undefined) throw new Error('Nothing remembered');
    const others = ['a', 'b', 'c', 'd', 'e'].map((customerNote) => ({ ...body, customerNote }));
    expect(others.reduce(withUnanswered, [body])).toEqual(others);
  });
});

it('leaves the action itself in the page, for a browser without scripts', () => {
  expect(keepingCheckout(lost)).toBe(lost);
  expect(keepingPayment(lost)).toBe(lost);
});
