/**
 * How Drizzle maps TypeScript keys to column names (`priceAmount` -> `price_amount`).
 * The client and drizzle-kit must use the same value, or queries name columns that the
 * migrations never created; both import it from here.
 */
export const DB_CASING = 'snake_case';
