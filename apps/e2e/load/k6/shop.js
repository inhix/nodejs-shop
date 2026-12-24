import exec from 'k6/execution';
import http from 'k6/http';
import { sleep } from 'k6';
import { Counter, Rate } from 'k6/metrics';

const API = __ENV.API_URL;

/** Answers the shop should never give under load: 5xx, no answer, or a status nobody expected. */
export const unexpected = new Counter('unexpected_answers');
/** Requests refused by a limit per IP address. */
export const limited = new Rate('limited');

let reported = false;

/** The targets (#490), by what the request is for: the 95th percentile in milliseconds. */
const TARGETS = { read: 300, cart: 300, checkout: 1000 };

/** Every request the scenarios make; payment waits for the bank, so it has no target. */
const ROUTES = {
  'GET /store/categories': 'read',
  'GET /store/products': 'read',
  'GET /store/products?q': 'read',
  'GET /store/products?filters': 'read',
  'GET /store/facets': 'read',
  'GET /store/products/{slug}': 'read',
  'GET /store/suggestions': 'read',
  'GET /store/popular-searches': 'read',
  'GET /store/popular-fabrics': 'read',
  'GET /store/checkout/options': 'read',
  'GET /store/delivery/cities': 'read',
  'GET /store/delivery/points': 'read',
  'GET /store/cart': 'cart',
  'POST /store/cart/items': 'cart',
  'PATCH /store/cart/items/{id}': 'cart',
  'POST /store/checkout': 'checkout',
  'POST /store/orders/{id}/payments': 'payment',
};

/** One threshold per route: k6 reports a route's own numbers only when it has one. */
export const thresholds = {
  unexpected_answers: ['count==0'],
  ...Object.fromEntries(
    Object.entries(ROUTES).map(([route, kind]) => [
      `http_req_duration{name:${route}}`,
      [TARGETS[kind] === undefined ? 'max>=0' : `p(95)<${TARGETS[kind]}`],
    ]),
  ),
};

export const summaryTrendStats = ['med', 'p(95)', 'p(99)', 'max', 'count'];

/** The whole result as JSON, for the report `run.ts` writes. */
export function handleSummary(data) {
  return { [__ENV.RESULT_FILE]: JSON.stringify(data) };
}

/** As a person: 1 to 3 seconds between steps. */
export function think() {
  sleep(1 + Math.random() * 2);
}

export function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

/** The n-th address and phone of a flow: flows never share one, so limits count like in life. */
export function customer(flow, n) {
  const digits = String(n).padStart(6, '0');
  return {
    ip: `10.${flow}.${Math.floor(n / 250) % 250}.${n % 250}`,
    phone: `+38050${flow % 10}${digits}`,
    email: `load-${flow}-${n}@shop.example`,
    cart: null,
    /** Set where refusals by a limit are what the scenario counts. */
    mayBeLimited: false,
  };
}

/** A new customer for every iteration of the flow. */
export function nextCustomer(flow) {
  return customer(flow, exec.scenario.iterationInTest);
}

/**
 * One request as the storefront makes it for a customer: their address in `X-Forwarded-For`,
 * their cart token. `expected` are the answers that are fine besides 200 and 201.
 */
export function call(who, method, route, path, { body, headers = {}, expected = [] } = {}) {
  const response = http.request(method, `${API}${path}`, body ? JSON.stringify(body) : null, {
    headers: {
      'x-forwarded-for': who.ip,
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(who.cart === null ? {} : { 'x-cart-token': who.cart }),
      ...headers,
    },
    tags: { name: `${method} ${route}` },
  });
  limited.add(response.status === 429, { name: `${method} ${route}` });
  const fine = [200, 201, ...(who.mayBeLimited ? [429] : []), ...expected];
  if (!fine.includes(response.status)) {
    unexpected.add(1, { name: `${method} ${route}`, status: String(response.status) });
    // One example per virtual user: an overloaded shop would otherwise fill the screen.
    if (!reported) {
      console.error(`${method} ${path}: ${response.status} ${String(response.body).slice(0, 200)}`);
      reported = true;
    }
  }
  return response;
}

/** The body, or `null` when the request was refused. */
export function get(who, route, path = route, options = {}) {
  const response = call(who, 'GET', route, path, options);
  return response.status === 200 ? response.json() : null;
}

/** Adds to the cart and keeps the token of a new one; the cart, or `null` when refused. */
export function addToCart(who, variantId, quantity, options = {}) {
  const response = call(who, 'POST', '/store/cart/items', '/store/cart/items', {
    body: { variantId, quantity },
    ...options,
  });
  if (response.status !== 200) return null;
  const cart = response.json();
  if (cart.cartToken) who.cart = cart.cartToken;
  return cart;
}

export function checkout(who, cart, paymentMethod, options = {}) {
  return call(who, 'POST', '/store/checkout', '/store/checkout', {
    headers: {
      'idempotency-key': `${who.email}-${exec.scenario.startTime}`.replace(/[^\w-]/g, '-'),
    },
    body: {
      paymentMethod,
      customer: { lastName: 'Тест', firstName: 'Покупець', email: who.email, phone: who.phone },
      delivery: { pickupPointId: __ENV.PICKUP_POINT_ID },
      expectedTotal: cart.subtotal,
    },
    ...options,
  });
}

/** What the customers choose from, picked by `run.ts`: categories, and products in stock. */
export const catalog = JSON.parse(open('/out/catalog.json'));
