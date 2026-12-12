import { z } from 'zod';

import { problemDetailsSchema } from './problem-details.js';

export const VALIDATION_ERROR_CODE = 'validation_error';

/** Which part of the request a field error refers to. */
export const requestLocationSchema = z
  .enum(['body', 'query', 'params'])
  .meta({ id: 'RequestLocation' });

export type RequestLocation = z.infer<typeof requestLocationSchema>;

/** One invalid field, in the shape of RFC 9457's own example (`pointer`, `detail`). */
export const fieldErrorSchema = z
  .object({
    in: requestLocationSchema,
    /** JSON Pointer (RFC 6901) into that part of the request; `""` means the whole part. */
    pointer: z.string(),
    /**
     * Zod's issue code, e.g. `invalid_type`, `too_small`, `unrecognized_keys`, or one of the
     * API's own for a rule Zod cannot check alone, e.g. `invalid_phone` (#185 J15).
     */
    code: z.string(),
    detail: z.string(),
  })
  .meta({ id: 'FieldError' });

export type FieldError = z.infer<typeof fieldErrorSchema>;

export const validationProblemSchema = problemDetailsSchema
  .extend({
    status: z.literal(400),
    code: z.literal(VALIDATION_ERROR_CODE),
    errors: z.array(fieldErrorSchema).min(1),
  })
  .meta({
    id: 'ValidationProblem',
    description: 'The request body, query or path parameters are invalid.',
  });

export type ValidationProblem = z.infer<typeof validationProblemSchema>;
