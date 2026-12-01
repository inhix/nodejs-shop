import { z } from 'zod';

/** Path parameters of routes like `/products/{id}`. */
export const idParamsSchema = z.strictObject({ id: z.uuid() });

export type IdParams = z.infer<typeof idParamsSchema>;
