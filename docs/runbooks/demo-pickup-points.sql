-- Demo only: a few made-up Nova Poshta cities and pickup points (no Nova Poshta key in the demo).
BEGIN;
WITH c(ref, name, region) AS (VALUES
  ('demo-city-kyiv', 'Київ', 'Київська'),
  ('demo-city-lviv', 'Львів', 'Львівська'),
  ('demo-city-odesa', 'Одеса', 'Одеська'))
INSERT INTO delivery_cities (carrier, provider_ref, name, region, search_key, is_active, last_seen_at)
SELECT 'nova_poshta', ref, name, region, lower(name), true, now() FROM c
ON CONFLICT (carrier, provider_ref) DO NOTHING;

WITH p(city_ref, ref, kind, num, addr, ptype) AS (VALUES
  ('demo-city-kyiv', 'demo-pp-kyiv-1', 'branch', '1', 'вул. Пирогівський шлях, 135', 'Branch'),
  ('demo-city-kyiv', 'demo-pp-kyiv-25', 'branch', '25', 'вул. Хрещатик, 22', 'Branch'),
  ('demo-city-kyiv', 'demo-pp-kyiv-31007', 'locker', '31007', 'просп. Перемоги, 10 (поштомат)', 'Postomat'),
  ('demo-city-lviv', 'demo-pp-lviv-3', 'branch', '3', 'вул. Городоцька, 120', 'Branch'),
  ('demo-city-lviv', 'demo-pp-lviv-12', 'branch', '12', 'просп. Свободи, 5', 'Branch'),
  ('demo-city-odesa', 'demo-pp-odesa-7', 'branch', '7', 'вул. Дерибасівська, 14', 'Branch'))
INSERT INTO pickup_points (city_id, carrier, provider_ref, kind, number, name, short_address, search_key,
  max_weight_kg, provider_type, provider_category, provider_status, is_active, last_seen_at)
SELECT dc.id, 'nova_poshta', p.ref, p.kind, p.num,
  CASE p.kind WHEN 'branch' THEN 'Відділення №' ELSE 'Поштомат №' END || p.num || ': ' || p.addr,
  p.addr, lower(p.num || ' ' || p.addr),
  CASE p.kind WHEN 'branch' THEN 30 ELSE 20 END, p.ptype, CASE p.kind WHEN 'branch' THEN 'Branch' ELSE 'Postomat' END,
  'Working', true, now()
FROM p JOIN delivery_cities dc ON dc.carrier = 'nova_poshta' AND dc.provider_ref = p.city_ref
ON CONFLICT (carrier, provider_ref) DO NOTHING;
COMMIT;
SELECT count(*) AS pickup_points FROM pickup_points;
