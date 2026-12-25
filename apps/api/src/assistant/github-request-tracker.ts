import { httpUrlSchema } from '@shop/contracts';
import type { SentRequest } from '@shop/contracts';
import { z } from 'zod';

import { RequestNotSentError } from './request-tracker.js';
import type { RequestTracker, TrackedRequest } from './request-tracker.js';

const TIMEOUT_MS = 15_000;
const LABELS = { idea: 'staff-idea', problem: 'staff-problem' } as const;

const issueSchema = z.looseObject({ number: z.int().positive(), html_url: httpUrlSchema });

export interface GithubOptions {
  readonly baseUrl: string;
  /** `owner/name`. */
  readonly repository: string;
  /** May only write this repository's issues. A credential: never logged. */
  readonly token: string;
}

/** Requests as GitHub issues (docs/vendor/github/issues-api.md). Never retried: no idempotency. */
export class GithubRequestTracker implements RequestTracker {
  constructor(private readonly options: GithubOptions) {}

  async create({ kind, title, body }: TrackedRequest): Promise<SentRequest> {
    const { baseUrl, repository, token } = this.options;
    let response: Response;
    let answer: unknown;
    try {
      response = await fetch(`${baseUrl}/repos/${repository}/issues`, {
        method: 'POST',
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'user-agent': 'shop-api',
          'x-github-api-version': '2026-03-10',
        },
        body: JSON.stringify({ title, body, labels: [LABELS[kind]] }),
        // A renamed repository redirects, and following that would turn the POST into a GET.
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      answer = await response.json().catch(() => undefined);
    } catch {
      throw new RequestNotSentError('no_answer');
    }
    if (response.status >= 500) throw new RequestNotSentError('no_answer', response.status);
    if (!response.ok) throw new RequestNotSentError('refused', response.status);
    const issue = issueSchema.safeParse(answer);
    if (!issue.success) throw new RequestNotSentError('no_answer', response.status);
    return { number: issue.data.number, url: issue.data.html_url };
  }
}
