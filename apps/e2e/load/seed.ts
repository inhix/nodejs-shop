/** How big the test shop is: the most the owner expects, not today's few hundred products. */
export const PRODUCTS = 20_000;
export const VARIANTS_PER_PRODUCT = 4;
const PAST_ORDERS = 20_000;

/** Nova Poshta branches of one made-up city; the first is where test orders go. */
const BRANCHES = 1_000;
export const PICKUP_POINT_ID = '0193b6d0-0000-7000-8000-00000000b001';
const CITY_ID = '0193b6d0-0000-7000-8000-00000000c001';

/** The product with one piece left, for the scenario where everybody wants it. */
export const LAST_ITEM_VARIANT_ID = '0193b6d0-0000-7000-8000-00000000a001';

/**
 * The test shop, written with SQL because entering it through the admin API would take an hour.
 * Everything follows from the row's number, so every run has the same shop. 8 top categories
 * with 4 subcategories each, 5 of the 8 fabric; every seventh variant is sold out. Past orders
 * go in as completed, with the trigger that allows only new statuses switched off for a moment.
 */
export const SEED_SQL = `
CREATE TEMP TABLE words AS SELECT
  ARRAY['Бавовна','Льон','Сатин','Батист','Поплін','Фланель','Муслін','Віскоза','Шовк','Трикотаж'] AS fabric,
  ARRAY['bavovna','lon','satyn','batyst','poplin','flanel','muslin','viskoza','shovk','trykotazh'] AS fabric_slug,
  ARRAY['Подушка','Скатертина','Рушник','Ковдра','Сумка','Нитки','Ґудзики','Тасьма'] AS piece,
  ARRAY['podushka','skatertyna','rushnyk','kovdra','sumka','nytky','gudzyky','tasma'] AS piece_slug,
  ARRAY['білий','бежевий','жовтий','помаранчевий','червоний','рожевий','фіолетовий','синій','блакитний','зелений','сірий','чорний'] AS colour,
  ARRAY['white','beige','yellow','orange','red','pink','purple','blue','light_blue','green','grey','black'] AS family,
  ARRAY['квіти','смужка','клітинка','горошок','листя','птахи','однотонний'] AS motif,
  ARRAY['floral','stripes','check','dots','print','print','plain'] AS pattern,
  ARRAY['cotton','linen','viscose','polyester','wool','silk'] AS fibre;

INSERT INTO categories (slug, name, sort_order)
SELECT 'rozdil-' || n, jsonb_build_object('uk', 'Розділ ' || n, 'en', 'Section ' || n), n
FROM generate_series(1, 8) n;
INSERT INTO categories (parent_id, slug, name, sort_order)
SELECT id, slug || '-' || n, jsonb_build_object('uk', 'Група ' || sort_order || '.' || n), n
FROM categories, generate_series(1, 4) n;

CREATE TEMP TABLE item AS
SELECT i, uuidv7() AS id, leaf.id AS category_id, leaf.n <= 20 AS is_fabric
FROM generate_series(1, ${String(PRODUCTS)}) i
JOIN (SELECT c.id, row_number() OVER (ORDER BY top.sort_order, c.sort_order) AS n
      FROM categories c JOIN categories top ON top.id = c.parent_id) leaf ON leaf.n = i % 32 + 1;

INSERT INTO products (id, category_id, slug, name, description, status, sample_price_amount)
SELECT id, category_id,
  CASE WHEN is_fabric THEN fabric_slug[i % 10 + 1] ELSE piece_slug[i % 8 + 1] END || '-' || i,
  jsonb_build_object('uk', concat_ws(' ', CASE WHEN is_fabric THEN fabric[i % 10 + 1] ELSE piece[i % 8 + 1] END,
    motif[i / 3 % 7 + 1], colour[i / 7 % 12 + 1], i), 'en', 'Item ' || i),
  jsonb_build_object('uk', repeat('М''яка тканина для одягу, постільної білизни та декору. ', 4) || motif[i / 3 % 7 + 1]),
  CASE WHEN i % 20 = 0 THEN 'draft' ELSE 'active' END,
  CASE WHEN is_fabric THEN 2000 END
FROM item, words;

INSERT INTO product_details (product_id, composition, fibre_group, width_cm, density_gsm, pattern)
SELECT id, jsonb_build_array(jsonb_build_object('fibre', fibre[i / 5 % 6 + 1], 'percent', 100)),
  fibre[i / 5 % 6 + 1], 140 + i % 100, 80 + i % 200, pattern[i / 3 % 7 + 1]
FROM item, words WHERE is_fabric;

INSERT INTO product_variants (product_id, sku, price_amount, attributes, measure, min_quantity, quantity_step, color_families, swatch_hex)
SELECT id, 'LOAD-' || i || '-' || v, 1000 + i * 37 % 40000,
  jsonb_build_object('color', colour[(i / 7 + v) % 12 + 1]),
  CASE WHEN is_fabric THEN 'length' ELSE 'piece' END,
  CASE WHEN is_fabric THEN 5 ELSE 1 END, CASE WHEN is_fabric THEN 5 ELSE 1 END,
  ARRAY[family[(i / 7 + v) % 12 + 1]], '#a0b0c0'
FROM item, words, generate_series(1, ${String(VARIANTS_PER_PRODUCT)}) v;

INSERT INTO product_images (product_id, s3_key, sort_order)
SELECT id, 'load/' || i || '-' || n || '.webp', n FROM item, generate_series(0, 1) n;

INSERT INTO stock_levels (variant_id, on_hand)
SELECT id, CASE WHEN row_number() OVER (ORDER BY id) % 7 = 0 THEN 0 ELSE 1000000 END FROM product_variants;

INSERT INTO product_variants (id, product_id, sku, price_amount)
SELECT '${LAST_ITEM_VARIANT_ID}', id, 'LOAD-LAST', 50000 FROM item WHERE i = 31;
INSERT INTO stock_levels (variant_id, on_hand) VALUES ('${LAST_ITEM_VARIANT_ID}', 1);

INSERT INTO delivery_cities (id, carrier, provider_ref, name, region, search_key, is_active, last_seen_at)
VALUES ('${CITY_ID}', 'nova_poshta', 'load-city', 'Тестоград', 'Київська', 'тестоград', true, now());
INSERT INTO pickup_points (id, city_id, carrier, provider_ref, kind, number, name, short_address, search_key, postal_code, max_weight_kg, schedule, provider_type, provider_category, provider_status, is_active, last_seen_at)
SELECT CASE WHEN n = 1 THEN '${PICKUP_POINT_ID}' ELSE uuidv7() END, '${CITY_ID}', 'nova_poshta', 'load-' || n, 'branch', n::text,
  'Відділення №' || n || ': вул. Тестова, ' || n, 'Тестоград, Тестова, ' || n, n || ' тестова ' || n, '01001', 1100,
  '{"Monday":"08:00-20:00"}', 'branch', 'Branch', 'Working', true, now()
FROM generate_series(1, ${String(BRANCHES)}) n;

ALTER TABLE orders DISABLE TRIGGER orders_status_change;
CREATE TEMP TABLE sold AS
SELECT n, uuidv7() AS order_id, now() - n % 365 * interval '1 day' AS at
FROM generate_series(1, ${String(PAST_ORDERS)}) n;
CREATE TEMP TABLE bought AS
SELECT v.id, v.sku, v.price_amount, v.measure, v.min_quantity * 2 AS quantity, p.name, row_number() OVER (ORDER BY v.id) AS n
FROM product_variants v JOIN products p ON p.id = v.product_id;
INSERT INTO orders (id, access_token_hash, status, status_changed_at, payment_method, customer_email, customer_phone,
  customer_last_name, customer_first_name, subtotal_amount, total_amount, created_at)
SELECT order_id, order_id::text, 'completed', at, 'cod', 'buyer' || sold.n % 9000 || '@shop.example',
  '+38067' || lpad((sold.n % 9000)::text, 7, '0'), 'Тест', 'Покупець', price_amount * quantity, price_amount * quantity, at
FROM sold JOIN bought ON bought.n = sold.n * 3;
INSERT INTO order_items (order_id, variant_id, product_name, sku, variant_attributes, unit_price_amount, quantity, line_total_amount, measure)
SELECT order_id, id, name, sku, '{}', price_amount, quantity, price_amount * quantity, measure
FROM sold JOIN bought ON bought.n = sold.n * 3;
ALTER TABLE orders ENABLE TRIGGER orders_status_change;

INSERT INTO search_counts (day, locale, query, searches)
SELECT (now() AT TIME ZONE 'UTC')::date - d, 'uk', lower(fabric[q % 10 + 1]) || ' ' || q, 1 + q % 40
FROM words, generate_series(0, 29) d, generate_series(1, 500) q;

VACUUM ANALYZE;
`;
