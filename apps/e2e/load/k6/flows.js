import { sleep } from 'k6';

import { addToCart, call, catalog, checkout, get, nextCustomer, pick, think } from './shop.js';

const COLOURS = ['white', 'blue', 'green', 'black', 'red', 'beige'];
const FIBRES = ['cotton', 'linen', 'viscose', 'wool'];
const SEARCHES = [
  'бавовна',
  'льон синій',
  'сатин квіти',
  'фланель',
  'подушка',
  'бавовнв',
  'LOAD-12',
];

/** A catalog page asks for the list and the filter counts, as the storefront does. */
function catalogPage(who, query, route = '/store/products') {
  const list = get(who, route, `/store/products?limit=24&${query}`);
  get(who, '/store/facets', `/store/facets?${query}`);
  return list;
}

/** Opens a product and returns a variant that can be ordered. */
function openProduct(who, slug) {
  const product = get(who, '/store/products/{slug}', `/store/products/${slug}`);
  return product?.variants.find((variant) => variant.inStock) ?? null;
}

/** Home, a category, a filter, the next page, a search, a product. */
export function browse(_, who = nextCustomer(1)) {
  get(who, '/store/categories');
  get(who, '/store/popular-fabrics');
  think();
  const query = `category=${pick(catalog.categories)}`;
  const list = catalogPage(who, query);
  think();
  const filters = `${query}&color=${pick(COLOURS)}&fibre=${pick(FIBRES)}&inStock=true`;
  catalogPage(who, filters, '/store/products?filters');
  think();
  if (list?.nextCursor) {
    get(
      who,
      '/store/products',
      `/store/products?limit=24&${query}&cursor=${encodeURIComponent(list.nextCursor)}`,
    );
    think();
  }
  catalogPage(who, `q=${encodeURIComponent(pick(SEARCHES))}`, '/store/products?q');
  think();
  openProduct(who, pick(catalog.products));
  think();
}

/** Types a search letter by letter, then looks at what it finds. */
export function suggest(_, who = nextCustomer(2)) {
  get(who, '/store/popular-searches');
  think();
  const text = pick(SEARCHES);
  for (let length = 2; length <= text.length; length += 1) {
    get(
      who,
      '/store/suggestions',
      `/store/suggestions?q=${encodeURIComponent(text.slice(0, length))}`,
    );
    sleep(0.25);
  }
  catalogPage(who, `q=${encodeURIComponent(text)}`, '/store/products?q');
  think();
}

/** Puts two products into the cart and changes one; returns the cart. */
export function fillCart(_, who = nextCustomer(3)) {
  let cart = null;
  for (let line = 0; line < 2; line += 1) {
    const variant = openProduct(who, pick(catalog.products));
    think();
    if (variant === null) continue;
    cart = addToCart(who, variant.id, variant.minQuantity) ?? cart;
    think();
  }
  if (cart === null) return null;
  const line = cart.lines[0];
  call(who, 'PATCH', '/store/cart/items/{id}', `/store/cart/items/${line.variantId}`, {
    body: { quantity: line.quantity + line.quantityStep },
  });
  think();
  return get(who, '/store/cart');
}

/** Fills a cart and orders, half by card up to the bank's page, half cash on delivery. */
export function order(_, who = nextCustomer(4)) {
  const cart = fillCart(null, who);
  if (cart === null) return;
  get(who, '/store/checkout/options');
  const cities = get(
    who,
    '/store/delivery/cities',
    `/store/delivery/cities?q=${encodeURIComponent('тес')}`,
  );
  think();
  if (cities)
    get(who, '/store/delivery/points', `/store/delivery/points?cityId=${cities.items[0].id}&q=1`);
  think();
  const method = Math.random() < 0.5 ? 'card' : 'cod';
  const placed = checkout(who, cart, method);
  if (placed.status !== 201 || method === 'cod') return;
  const { orderId, accessToken } = placed.json();
  call(who, 'POST', '/store/orders/{id}/payments', `/store/orders/${orderId}/payments`, {
    headers: { 'x-order-token': accessToken, 'idempotency-key': `pay-${orderId}` },
    body: { provider: 'monobank' },
  });
}
