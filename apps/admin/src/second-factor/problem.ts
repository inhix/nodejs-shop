import { INCORRECT_SECOND_FACTOR_CODE, PASSWORD_ERROR_CODES } from '@shop/contracts';
import type { ApiError } from '@shop/next-session/api-error';
import { UNAVAILABLE_CODE, UNKNOWN_ERROR_CODE } from '@shop/next-session/api-error';

/** The keys under `SecondFactor.problems` in the messages. */
export type SecondFactorProblem =
  | 'codeMissing'
  | 'incorrectCode'
  | 'passwordMissing'
  | 'incorrectPassword'
  | 'rateLimited'
  /** No answer to a confirmation or to new codes: it may have worked, the codes never shown. */
  | 'confirmLost'
  | 'newCodesLost'
  /** The set-up was finished or replaced in another tab. */
  | 'notStarted'
  | 'unavailable'
  | 'generic';

/** Why a step failed, as its form shows it. Never the code or password that was typed. */
export interface Refused {
  readonly problem: SecondFactorProblem;
  /** With `rateLimited`: whole minutes to wait. */
  readonly minutes?: number;
}

/** Problems with what was typed: shown at the field. The others are shown above the form. */
const FIELD_PROBLEMS: ReadonlySet<SecondFactorProblem> = new Set([
  'codeMissing',
  'incorrectCode',
  'passwordMissing',
  'incorrectPassword',
]);

export function isFieldProblem(problem: SecondFactorProblem): boolean {
  return FIELD_PROBLEMS.has(problem);
}

/** `lost`: what to say when the API did not answer, for a step that may have worked anyway. */
export function refusedBy(error: ApiError, minutes: number, lost?: SecondFactorProblem): Refused {
  if (lost !== undefined && [UNAVAILABLE_CODE, UNKNOWN_ERROR_CODE].includes(error.code)) {
    return { problem: lost };
  }
  const fieldCodes = error.fieldErrors?.map((field) => field.code) ?? [];
  if (fieldCodes.includes(INCORRECT_SECOND_FACTOR_CODE)) return { problem: 'incorrectCode' };
  if (fieldCodes.includes(PASSWORD_ERROR_CODES.incorrect)) return { problem: 'incorrectPassword' };
  if (error.code === 'rate_limited') return { problem: 'rateLimited', minutes };
  if (error.code === 'second_factor_not_started') return { problem: 'notStarted' };
  if (error.code === UNAVAILABLE_CODE || error.code === 'database_busy') {
    return { problem: 'unavailable' };
  }
  return { problem: 'generic' };
}
