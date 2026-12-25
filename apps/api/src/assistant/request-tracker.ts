import type { RequestKind, SentRequest } from '@shop/contracts';

export interface TrackedRequest {
  readonly kind: RequestKind;
  readonly title: string;
  /** Markdown. */
  readonly body: string;
}

/** `refused`: nothing was created. `no_answer`: it may have been, so nobody should just resend. */
export class RequestNotSentError extends Error {
  constructor(
    readonly reason: 'refused' | 'no_answer',
    readonly status?: number,
  ) {
    super(`The request was not taken: ${reason}`);
    this.name = 'RequestNotSentError';
  }
}

/** Where requests to the developer go (ADR 0039). Throws `RequestNotSentError`. */
export interface RequestTracker {
  create(request: TrackedRequest): Promise<SentRequest>;
}

export const REQUEST_TRACKER = Symbol('REQUEST_TRACKER');
