import { z } from 'zod';

/**
 * A UUID in a request, lower-cased. UUIDs are case-insensitive (RFC 9562) and Postgres
 * compares them that way, but code compares them as text: an upper-case ID once got past the
 * category cycle check (#105). Every ID a client sends goes through this; responses carry the
 * lower-case IDs Postgres returns.
 */
export const uuidInputSchema = z.uuid().toLowerCase();

/** Path parameters of routes like `/products/{id}`. */
export const idParamsSchema = z.strictObject({ id: uuidInputSchema });

export type IdParams = z.infer<typeof idParamsSchema>;
