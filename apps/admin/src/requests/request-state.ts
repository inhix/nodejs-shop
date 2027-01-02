import type { SupportRequest, SupportRequestStatus } from '@shop/contracts';

/** The API's refusals staff can do something about; any other is `generic`. */
const PROBLEMS = ['stale_version', 'not_found', 'forbidden', 'unavailable'] as const;

export type RequestProblem = (typeof PROBLEMS)[number] | 'generic';

export function requestProblem(code: string): RequestProblem {
  return PROBLEMS.find((known) => known === code) ?? 'generic';
}

export interface RequestState {
  readonly problem?: RequestProblem;
}

export interface RequestStep {
  /** The button's text, under `Request.steps` in the messages. */
  readonly key: 'take' | 'takeOver' | 'finish' | 'giveBack' | 'reopen';
  readonly status: SupportRequestStatus;
}

/** What this person can do with the request now; the first is the usual next step. */
export function stepsFor(
  { status, assignee }: Pick<SupportRequest, 'status' | 'assignee'>,
  userId: string | undefined,
): readonly RequestStep[] {
  const finish = { key: 'finish', status: 'done' } as const;
  switch (status) {
    case 'waiting':
      return [{ key: 'take', status: 'taken' }, finish];
    case 'taken':
      return assignee?.id === userId
        ? [finish, { key: 'giveBack', status: 'waiting' }]
        : [{ key: 'takeOver', status: 'taken' }];
    case 'done':
      return [{ key: 'reopen', status: 'taken' }];
  }
}
