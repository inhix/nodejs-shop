import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type { SendRequest, SentRequest, User } from '@shop/contracts';

import { ProblemException } from '../http/problem-details.filter.js';
import { RATE_LIMITS } from '../http/rate-limit/policies.js';
import { RateLimiter } from '../http/rate-limit/rate-limiter.js';
import { AuditService } from '../platform/audit/audit.service.js';
import { hasPermission } from '../users/permissions.js';
import type { RequestAccess } from './guide-prompt.js';
import { trackedRequest } from './request-body.js';
import { REQUEST_TRACKER, RequestNotSentError } from './request-tracker.js';
import type { RequestTracker } from './request-tracker.js';

/** Requests to the developer (#549, ADR 0039). An administrator is waiting, so it is sent at once. */
@Injectable()
export class RequestsService {
  private readonly logger = new Logger(RequestsService.name);

  constructor(
    @Inject(REQUEST_TRACKER) private readonly tracker: RequestTracker | undefined,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  accessOf({ role }: User): RequestAccess {
    if (this.tracker === undefined) return 'off';
    return hasPermission(role, 'requests:send') ? 'send' : 'ask_admin';
  }

  async send(request: SendRequest, { id }: User, requestId: string): Promise<SentRequest> {
    if (this.tracker === undefined) {
      throw new ProblemException(HttpStatus.SERVICE_UNAVAILABLE, {
        code: 'requests_not_configured',
        detail: 'Requests to the developer are not set up for this shop.',
      });
    }
    await this.limiter.consume(RATE_LIMITS.developerRequestsPerUser, id);
    const sent = await this.create(this.tracker, request);
    await this.remember(sent, id, requestId);
    return sent;
  }

  private async create(tracker: RequestTracker, request: SendRequest): Promise<SentRequest> {
    try {
      return await tracker.create(trackedRequest(request));
    } catch (error) {
      if (!(error instanceof RequestNotSentError)) throw error;
      this.logger.error({ status: error.status, reason: error.reason }, 'Request not sent');
      throw new ProblemException(
        HttpStatus.SERVICE_UNAVAILABLE,
        error.reason === 'refused'
          ? { code: 'request_not_sent', detail: 'GitHub did not take the request.' }
          : { code: 'request_maybe_sent', detail: 'GitHub did not answer: it may have it.' },
      );
    }
  }

  /** Who sent it: the issue does not say. It exists by now, so a failure here must not hide that. */
  private async remember(sent: SentRequest, userId: string, requestId: string): Promise<void> {
    try {
      await this.audit.record(
        {
          action: 'developer_request.sent',
          entityType: 'user',
          entityId: userId,
          changes: { issue: { from: null, to: sent.number } },
        },
        { actorId: userId, requestId },
      );
    } catch (error) {
      this.logger.error({ err: error, issue: sent.number }, 'Sent request not in the audit log');
    }
  }
}
