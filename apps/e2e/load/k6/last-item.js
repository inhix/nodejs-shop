/** Everybody has the last piece in the cart and orders in the same second. One may get it. */
import { sleep } from 'k6';
import { Counter } from 'k6/metrics';

import { addToCart, checkout, customer, summaryTrendStats, thresholds } from './shop.js';

export { handleSummary } from './shop.js';

const placed = new Counter('orders_placed');
const soldOut = new Counter('orders_refused_sold_out');

const customers = Number(__ENV.CUSTOMERS);

export const options = {
  scenarios: {
    buyers: { executor: 'per-vu-iterations', vus: customers, iterations: 1, maxDuration: '60s' },
  },
  thresholds: {
    ...thresholds,
    orders_placed: ['count==1'],
    orders_refused_sold_out: [`count==${customers - 1}`],
  },
  summaryTrendStats,
};

export function setup() {
  return { orderAt: Date.now() + 15_000 };
}

export default function buy({ orderAt }) {
  const who = customer(5, __VU);
  sleep(Math.random() * 5);
  const cart = addToCart(who, __ENV.LAST_ITEM_VARIANT_ID, 1);
  if (cart === null) return;
  sleep(Math.max(0, orderAt - Date.now()) / 1000);
  const answer = checkout(who, cart, 'cod', { expected: [409] });
  if (answer.status === 201) placed.add(1);
  else if (['insufficient_stock', 'cart_not_ready'].includes(answer.json('code'))) soldOut.add(1);
}
