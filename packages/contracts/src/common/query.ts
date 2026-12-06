import { z } from 'zod';

/**
 * A whole number sent as a query string value: plain digits only, then checked by `schema`.
 * `z.coerce.number()` also turned `0x10`, `1e1`, padded values and an empty value into
 * numbers; those now fail as "expected a number" (#102).
 */
export function queryInteger<T extends z.ZodType<number>>(schema: T): z.ZodType<z.output<T>> {
  return z.preprocess(
    (value) => (typeof value === 'string' && /^\d{1,15}$/.test(value) ? Number(value) : value),
    schema,
  );
}
