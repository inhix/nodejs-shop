import { sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';

/** SKU matches outrank any text match (#82). */
const SKU_MATCH_BOOST = 10;

/** Below this many letters and digits, typos are not tolerated: «ак» would match too much. */
const MIN_FUZZY_LENGTH = 3;

/** `%`, `_` and `\\` in a query are literal characters, not wildcards. */
export function escapeLike(text: string): string {
  return text.replaceAll(/[\\%_]/g, (character) => `\\${character}`);
}

/**
 * `q` for matching: its words as a prefix `tsquery` (`NULL` without any), its text as the
 * trigram columns store it, and whether it is long enough to tolerate typos.
 */
function parsedQuery(q: string): { fuzzy: boolean; prefixes: SQL; normalized: SQL } {
  const fuzzy = (q.match(/[\p{L}\p{N}]/gu) ?? []).length >= MIN_FUZZY_LENGTH;
  // Lexemes are quoted for to_tsquery (quotes doubled, backslashes dropped): the parser keeps
  // `:` inside URLs and paths (`shop.ua/x:1`), which unquoted would be tsquery syntax.
  const prefixes = sql`(
    SELECT to_tsquery('simple', string_agg(
      '''' || replace(replace(lexeme, '\\', ''), '''', '''''') || ''':*', ' & '))
    FROM unnest(to_tsvector('simple', shop_unaccent(${q})))
  )`;
  const normalized = sql`lower(shop_unaccent(${q}))`;
  return { fuzzy, prefixes, normalized };
}

/**
 * The search parts of the query for `q` (#82). Postgres has no Ukrainian configuration, so
 * words are matched by their start (`сукн` finds «сукня» and «сукні»), typos by trigram word
 * similarity at pg_trgm's default threshold (0.6), and SKUs by their start.
 *
 * The query's words come from Postgres's own parser, like the stored text (so `1.5` stays one
 * word), each unaccented, quoted and matched as a prefix: no character in `q` can become
 * `tsquery` syntax (#107). Candidates come from three lookups combined with UNION, each served
 * by its own index (text: GIN on `search_vector`; typos: trigram GIN on `search_name`; SKUs:
 * `lower(sku)` prefix); an OR across them made Postgres read every product (#107). Exported
 * for the plan test.
 */
export function searchTerms(q: string): { match: SQL; rank: SQL } {
  const { fuzzy, prefixes: query, normalized } = parsedQuery(q);
  const skuPrefix = `${escapeLike(q.trim().toLowerCase())}%`;
  const candidates = sql`(
    SELECT id FROM products WHERE search_vector @@ ${query}
    ${fuzzy ? sql`UNION SELECT id FROM products WHERE ${normalized} <% search_name` : sql``}
    UNION
    SELECT product_id FROM product_variants
    WHERE deleted_at IS NULL AND lower(sku) LIKE ${skuPrefix}
  )`;
  const skuMatch = sql`EXISTS (
    SELECT 1 FROM product_variants v
    WHERE v.product_id = p.id AND v.deleted_at IS NULL AND lower(v.sku) LIKE ${skuPrefix}
  )`;
  const textScore = sql`coalesce(ts_rank(p.search_vector, ${query}), 0)`;
  const fuzzyScore = fuzzy ? sql`word_similarity(${normalized}, p.search_name)` : sql`0`;
  return {
    match: sql`p.id IN ${candidates}`,
    rank: sql`round(((CASE WHEN ${skuMatch} THEN ${SKU_MATCH_BOOST} ELSE 0 END) + ${textScore} + ${fuzzyScore})::numeric, 6)`,
  };
}

/**
 * A text's words with one space between them, spelled as the catalog's stored words: without
 * punctuation, so staff hide "льон синій!" together with "льон синій" (#425 N3).
 */
export function wordsOf(text: SQL): SQL {
  return sql`btrim(regexp_replace(lower(shop_unaccent(${text})), '[^[:alnum:]]+', ' ', 'g'))`;
}

/**
 * Whether every one of `words` (from `wordsOf`) is a whole word of a product or category
 * customers can see. Searching is more forgiving, so finding something does not show that a text
 * is harmless: "льон синій купіть-деінде" finds a fabric through the typo tolerance (#425 N3).
 */
export function everyWordInCatalog(words: SQL): SQL {
  const query = sql`plainto_tsquery('simple', word)`;
  return sql`(${words} <> '' AND NOT EXISTS (
    SELECT 1 FROM string_to_table(${words}, ' ') AS word
    WHERE NOT EXISTS (
        SELECT 1 FROM products p
        WHERE p.status = 'active' AND p.deleted_at IS NULL AND p.search_vector @@ ${query}
      )
      AND NOT EXISTS (
        SELECT 1 FROM categories c
        WHERE c.deleted_at IS NULL
          AND to_tsvector('simple', ${categoryText(sql`c`)}) @@ ${query}
      )
  ))`;
}

/** What a category is found by: its name in every language and its slug's words. */
function categoryText(c: SQL): SQL {
  return sql`lower(shop_unaccent(
    concat_ws(' ', ${c}.name ->> 'uk', ${c}.name ->> 'en', ${c}.name ->> 'ru', replace(${c}.slug, '-', ' '))))`;
}

/**
 * The categories `q` names (#395), by the rules products are found by: words by their start,
 * then typos, in any language or the Latin slug. `by_word` tells the first from the second.
 * No index: a shop has tens of categories, not thousands.
 */
export function matchingCategories(q: string): SQL {
  const { fuzzy, prefixes, normalized } = parsedQuery(q);
  return sql`
    SELECT c.id, coalesce(to_tsvector('simple', named.text) @@ ${prefixes}, false) AS by_word
    FROM categories c
    CROSS JOIN LATERAL (
      SELECT ${categoryText(sql`c`)} AS text
    ) named
    WHERE c.deleted_at IS NULL
      AND (to_tsvector('simple', named.text) @@ ${prefixes}
        ${fuzzy ? sql`OR ${normalized} <% named.text` : sql``})
  `;
}
