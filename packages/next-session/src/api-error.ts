import { problemDetailsSchema, validationProblemSchema } from '@shop/contracts';
import type { RequestLocation } from '@shop/contracts';

/** No answer from the API at all: network error, timeout, connection refused. */
export const UNAVAILABLE_CODE = 'unavailable';
/** An answer that is not Problem Details, e.g. a proxy's HTML error page. */
export const UNKNOWN_ERROR_CODE = 'unknown_error';

export interface ApiFieldError {
  in: RequestLocation;
  /** A React Hook Form path (`variants.0.price.amount`); `root` for the whole request part. */
  path: string;
  /** The API's field error code, e.g. `too_small` or `invalid_phone`. Translated by the UI. */
  code: string;
}

/** A failed API call, reduced to what the UI branches on. Codes only, no English text. */
export interface ApiError {
  /** `null` when no response arrived. */
  status: number | null;
  code: string;
  requestId?: string;
  fieldErrors?: ApiFieldError[];
}

/**
 * Maps a failed call to an `ApiError`: `error` is openapi-fetch's `error` (the parsed body) or
 * what the call threw, and `response` is absent when no response arrived. The body is parsed
 * with the contract's schemas; one that does not parse gets a generic code, never a guess.
 */
export function toApiError(error: unknown, response?: Response): ApiError {
  if (response === undefined) return { status: null, code: UNAVAILABLE_CODE };
  const validation = validationProblemSchema.safeParse(error);
  if (validation.success) {
    const { code, requestId, errors } = validation.data;
    return {
      status: response.status,
      code,
      ...(requestId === undefined ? {} : { requestId }),
      fieldErrors: errors.map((e) => ({ in: e.in, path: pointerToPath(e.pointer), code: e.code })),
    };
  }
  const problem = problemDetailsSchema.safeParse(error);
  if (!problem.success) return { status: response.status, code: UNKNOWN_ERROR_CODE };
  const { code, requestId } = problem.data;
  return { status: response.status, code, ...(requestId === undefined ? {} : { requestId }) };
}

/** Whole minutes to wait after `rate_limited`, from the API's `Retry-After` (seconds); 1 if absent. */
export function retryAfterMinutes(response: Response): number {
  const seconds = Number(response.headers.get('retry-after'));
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds / 60) : 1;
}

/** RFC 6901 JSON Pointer (`/variants/0/price/amount`) to a dotted form path. */
export function pointerToPath(pointer: string): string {
  if (pointer === '') return 'root';
  return pointer
    .slice(1)
    .split('/')
    .map((token) => token.replaceAll('~1', '/').replaceAll('~0', '~'))
    .join('.');
}
