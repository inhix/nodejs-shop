import { runSql } from './containers.ts';

/** The storefront's catalog page size (apps/storefront catalog-params.ts). */
const CATALOG_PAGE_SIZE = 24;
import { API, CONTAINERS } from './stack-config.ts';
import type { StackState } from './stack-config.ts';

/** Made-up Nova Poshta data: the directory sync needs a key the tests never have. */
const PICKUP_POINTS_SQL = `
INSERT INTO delivery_cities (id, carrier, provider_ref, name, region, search_key, is_active, last_seen_at)
VALUES ('0193b6d0-0000-7000-8000-00000000c001', 'nova_poshta', 'e2e-city', 'Тестоград', 'Київська', 'тестоград', true, now()),
('0193b6d0-0000-7000-8000-00000000c002', 'nova_poshta', 'e2e-other-city', 'Дослідне', 'Одеська', 'дослідне', true, now());
INSERT INTO pickup_points (id, city_id, carrier, provider_ref, kind, number, name, short_address, search_key, postal_code, max_weight_kg, schedule, provider_type, provider_category, provider_status, is_active, last_seen_at) VALUES
('0193b6d0-0000-7000-8000-00000000b001', '0193b6d0-0000-7000-8000-00000000c001', 'nova_poshta', 'e2e-branch', 'branch', '1', 'Відділення №1: вул. Тестова, 1', 'Тестоград, Тестова, 1', '1 тестова', '01001', 1100, '{"Monday":"08:00-20:00"}', 'branch', 'Branch', 'Working', true, now()),
('0193b6d0-0000-7000-8000-00000000b002', '0193b6d0-0000-7000-8000-00000000c001', 'nova_poshta', 'e2e-locker', 'locker', '20001', 'Поштомат №20001: вул. Тестова, 2', 'Тестоград, Тестова, 2', '20001 тестова', '01001', 30, '{"Monday":"00:00-23:59"}', 'postomat', 'Postomat', 'Working', true, now()),
('0193b6d0-0000-7000-8000-00000000b003', '0193b6d0-0000-7000-8000-00000000c002', 'nova_poshta', 'e2e-other-branch', 'branch', '7', 'Відділення №7: вул. Нова, 7', 'Дослідне, Нова, 7', '7 нова', '65001', 1100, '{"Monday":"08:00-20:00"}', 'branch', 'Branch', 'Working', true, now());
`;

/** Five visitors' searches at once (ADR 0035): every test comes from one address. */
const POPULAR_SEARCHES_SQL = `
INSERT INTO search_counts (day, locale, query, searches)
VALUES ((now() AT TIME ZONE 'UTC')::date, 'uk', 'шапка', 9),
       ((now() AT TIME ZONE 'UTC')::date, 'uk', 'рідкісне', 4);
`;

/**
 * Fabrics customers bought (ADR 0036), by number, with how many did. In stock, and named
 * differently, so searching "тканина" still finds mostly sold-out ones.
 */
const POPULAR_FABRICS: Readonly<Record<number, number>> = { 3: 4, 4: 9, 5: 3, 6: 7 };

/**
 * The newest fabrics are in stock: "Новинки" shows what can be bought first (#779), and the popular
 * ones stay out of it. Called "Сатин", so "Тканина" still finds one in stock among the sold out.
 */
const NEWEST_IN_STOCK = 6;

/** The one product on sale (#752): 500 ₴ per metre, now 400 ₴. Its number, sold out like most. */
const FABRIC_ON_SALE = 12;
const SALE = {
  price: { amount: 40_000, currency: 'UAH' },
  startsOn: '2026-01-01',
  endsOn: '2099-12-31',
};

const skuOf = (fabric: number) => `E2E-FAB-${String(fabric).padStart(2, '0')}`;

/**
 * A cash-on-delivery order from each buyer, then their count. The worker's hourly job counts the
 * same orders, so a run that crosses the hour finds the same numbers.
 */
const POPULAR_FABRICS_SQL = `
CREATE TEMP TABLE sold AS
SELECT v.id AS variant_id, v.product_id, v.sku, v.price_amount, fabric.buyers, buyer, uuidv7() AS order_id
FROM (VALUES ${Object.entries(POPULAR_FABRICS)
  .map(([fabric, buyers]) => `('${skuOf(Number(fabric))}', ${String(buyers)})`)
  .join(', ')}) fabric (sku, buyers)
JOIN product_variants v ON v.sku = fabric.sku
CROSS JOIN LATERAL generate_series(1, fabric.buyers) buyer;
INSERT INTO orders (id, access_token_hash, status, payment_method, customer_email, customer_phone,
  customer_last_name, customer_first_name, subtotal_amount, total_amount)
SELECT order_id, order_id::text, 'confirmed', 'cod', 'e2e-buyer@shop.example',
  '+38050000' || lpad(buyer::text, 4, '0'), 'Тест', 'Покупець', price_amount * 10, price_amount * 10
FROM sold;
INSERT INTO order_items (order_id, variant_id, product_name, sku, variant_attributes,
  unit_price_amount, quantity, line_total_amount, measure)
SELECT order_id, variant_id, '{"uk": "Батист"}', sku, '{}', price_amount, 10, price_amount * 10, 'length'
FROM sold;
INSERT INTO order_status_history (order_id, to_status, event, actor_type)
SELECT order_id, 'confirmed', 'order_placed', 'customer' FROM sold;
INSERT INTO product_popularity (product_id, buyers)
SELECT product_id, count(*) FROM sold GROUP BY product_id;
`;

interface Created {
  id: string;
  slug: string;
  variants: { id: string }[];
}

/** Staff routes need a second factor (ADR 0037): gives the admin's one session one it passed. */
const ADMIN_PAST_SECOND_FACTOR_SQL = `
INSERT INTO second_factors (user_id, secret_sealed, last_used_step)
SELECT id, 'not a real secret', 1 FROM users WHERE email = 'e2e-admin@shop.example';
UPDATE sessions SET second_factor_passed_at = now()
WHERE user_id = (SELECT id FROM users WHERE email = 'e2e-admin@shop.example');
`;

/** Test data through the admin API, as staff would enter it (#342). */
export async function seed(adminPassword: string): Promise<Omit<StackState, 'pids'>> {
  runSql(CONTAINERS.postgres, PICKUP_POINTS_SQL + POPULAR_SEARCHES_SQL);

  const login = await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'e2e-admin@shop.example', password: adminPassword }),
  });
  if (!login.ok) throw new Error(`Admin sign-in failed: ${String(login.status)}`);
  const { token } = (await login.json()) as { token: string };
  runSql(CONTAINERS.postgres, ADMIN_PAST_SECOND_FACTOR_SQL);
  const call = async <T>(method: string, path: string, body: unknown): Promise<T> => {
    const response = await fetch(`${API}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok)
      throw new Error(`${method} ${path}: ${String(response.status)} ${await response.text()}`);
    return (await response.json()) as T;
  };

  const shoes = await call<{ id: string }>('POST', '/admin/categories', {
    name: { uk: 'Взуття', en: 'Shoes' },
    slug: 'vzuttia',
    parentId: null,
  });
  const product = (
    uk: string,
    en: string,
    variants: object[],
    categoryId = shoes.id,
    details: object | null = null,
    description = { uk: `${uk} для тестів.`, en: `${en} for tests.` },
    samplePrice: object | null = null,
  ) =>
    call<Created>('POST', '/admin/products', {
      categoryId,
      name: { uk, en },
      description,
      status: 'active',
      details,
      samplePrice,
      variants,
    });
  const sneakers = await product('Кеди', 'Sneakers', [
    { sku: 'E2E-SNK-40', price: { amount: 129_900, currency: 'UAH' }, attributes: { size: '40' } },
    { sku: 'E2E-SNK-41', price: { amount: 129_900, currency: 'UAH' }, attributes: { size: '41' } },
  ]);
  const hat = await product('Шапка', 'Hat', [
    { sku: 'E2E-HAT', price: { amount: 30_000, currency: 'UAH' }, attributes: {} },
  ]);
  // The one product with a Russian name (#729).
  await call('PATCH', `/admin/products/${hat.id}`, {
    version: 1,
    name: { uk: 'Шапка', en: 'Hat', ru: 'Шапка зимняя' },
  });
  for (const variant of [...sneakers.variants, ...hat.variants]) {
    await call('PUT', `/admin/variants/${variant.id}/stock`, {
      available: 100,
      version: 1,
      reason: 'received',
    });
  }
  /** The value for the `index`-th fabric (from 1), cycling through the list. */
  const pick = <T>(values: readonly T[], index: number): T => {
    const value = values[(index - 1) % values.length];
    if (value === undefined) throw new Error('Empty list');
    return value;
  };
  const LONG_DESCRIPTION = {
    uk: [
      'Бавовняна тканина для тестів, щільна й рівна, з м’яким грифом.',
      'Після першого прання сідає не більше ніж на 3%, тримає форму й не линяє. Підходить для суконь, сорочок, постільної білизни та дитячого одягу.',
      'Перед шиттям радимо випрати відріз при 40 °C і випрасувати з виворітного боку. Для штор візьміть на 10–15 см більше на підгин.',
      'Остання фраза довгого опису для тестів.',
    ].join('\n\n'),
    en: 'A long description for tests.',
  };
  // Lists of different lengths, so the 24 fabrics combine them in many ways. "Тканина 01" is
  // 100% cotton, 150 cm, 120 g/m², plain, white.
  const FABRIC_COMPOSITIONS = [
    [{ fibre: 'cotton', percent: 100 }],
    [{ fibre: 'linen', percent: 100 }],
    [{ fibre: 'viscose', percent: 100 }],
    [
      { fibre: 'cotton', percent: 80 },
      { fibre: 'polyester', percent: 20 },
    ],
    [
      { fibre: 'linen', percent: 55 },
      { fibre: 'cotton', percent: 45 },
    ],
  ];
  const FABRIC_WIDTHS = [150, 140, 180, 220];
  const FABRIC_DENSITIES = [120, 110, 160, 210, 185, 95];
  const FABRIC_PATTERNS = ['plain', 'stripes', 'check', 'dots', 'floral', 'print', 'plain'];
  const FABRIC_COLOURS = [
    { colorFamilies: ['white'], swatchHex: '#f3f1ec' },
    { colorFamilies: ['blue'], swatchHex: '#26324a' },
    { colorFamilies: ['beige'], swatchHex: '#cbb994' },
    { colorFamilies: ['red', 'black'], swatchHex: '#7a1f24' },
    { colorFamilies: ['green'], swatchHex: '#2f4a3a' },
    { colorFamilies: ['grey'], swatchHex: '#a4a4a2' },
    { colorFamilies: ['pink'], swatchHex: '#e4c3bd' },
    { colorFamilies: ['black'], swatchHex: '#1f1f1f' },
  ];
  // A full page of fabric, so the whole catalog has a second page for "Показати ще" (#359): at
  // 500 ₴ and mostly with no stock, they stay out of the tests that filter by price or stock. The
  // first has 50 m, for buying by length (#374).
  const fabric = await call<{ id: string }>('POST', '/admin/categories', {
    name: { uk: 'Тканини', en: 'Fabric' },
    slug: 'tkanyny',
    parentId: null,
  });
  // Nothing in it: in the menu, but not on the home page (#392).
  await call('POST', '/admin/categories', {
    name: { uk: 'Нитки', en: 'Threads' },
    slug: 'nytky',
    parentId: null,
  });
  let firstFabric: Created | undefined;
  for (let index = 1; index <= CATALOG_PAGE_SIZE; index += 1) {
    const number = String(index).padStart(2, '0');
    const popular = POPULAR_FABRICS[index] !== undefined;
    const newest = index > CATALOG_PAGE_SIZE - NEWEST_IN_STOCK;
    const created = await product(
      `${popular ? 'Батист' : newest ? 'Сатин' : 'Тканина'} ${number}`,
      `${popular ? 'Batiste' : newest ? 'Satin' : 'Fabric'} ${number}`,
      // Fabric sold by length (ADR 0032): 500 ₴ per metre, stored per 10 cm.
      [
        {
          measure: 'length',
          sku: skuOf(index),
          pricePerMetre: { amount: 50_000, currency: 'UAH' },
          ...(index === FABRIC_ON_SALE && { sale: SALE }),
          ...pick(FABRIC_COLOURS, index),
        },
      ],
      fabric.id,
      // Details (ADR 0033), varied so each filter option has products: see FABRIC_* above.
      {
        composition: pick(FABRIC_COMPOSITIONS, index),
        widthCm: pick(FABRIC_WIDTHS, index),
        densityGsm: pick(FABRIC_DENSITIES, index),
        pattern: pick(FABRIC_PATTERNS, index),
        // The first one's list is long (#385): two columns on wide screens, folded on a phone.
        ...(index === 1 && {
          extra: [
            { label: { uk: 'Плетіння' }, value: { uk: 'Полотняне' } },
            { label: { uk: 'Усадка' }, value: { uk: 'До 3%' } },
            { label: { uk: 'Прозорість' }, value: { uk: 'Непрозора' } },
            { label: { uk: 'Країна виробництва' }, value: { uk: 'Україна' } },
          ],
        }),
      },
      // The first one's description is long enough to fold on the product page (#383).
      index === 1 ? LONG_DESCRIPTION : undefined,
      // Samples (ADR 0034) of the one fabric in stock.
      index === 1 ? { amount: 2_500, currency: 'UAH' } : null,
    );
    firstFabric ??= created;
    if (popular || newest) {
      await call('PUT', `/admin/variants/${created.variants[0]?.id ?? ''}/stock`, {
        available: 500,
        version: 1,
        reason: 'received',
      });
    }
  }
  const fabricVariant = firstFabric?.variants[0]?.id;
  if (firstFabric === undefined || fabricVariant === undefined)
    throw new Error('The fabric has no variant');
  // 500 steps of 10 cm: 50 m.
  await call('PUT', `/admin/variants/${fabricVariant}/stock`, {
    available: 500,
    version: 1,
    reason: 'received',
  });
  runSql(CONTAINERS.postgres, POPULAR_FABRICS_SQL);
  const hatVariant = hat.variants[0]?.id;
  if (hatVariant === undefined) throw new Error('The hat has no variant');
  return {
    adminToken: token,
    products: { sneakers: sneakers.slug, hat: hat.slug, hatVariant, fabric: firstFabric.slug },
  };
}
