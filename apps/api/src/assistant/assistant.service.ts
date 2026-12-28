import { PassThrough, Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { guideLanguage } from '@shop/staff-guide';
import type { AssistantEvent, AssistantQuestion, AssistantStatus, User } from '@shop/contracts';

import { ProblemException } from '../http/problem-details.filter.js';
import { RATE_LIMITS } from '../http/rate-limit/policies.js';
import { RateLimiter } from '../http/rate-limit/rate-limiter.js';
import { contextFor, instructionsFor, draftingIn, openTopicLookup } from './guide-prompt.js';
import { RequestsService } from './requests.service.js';
import { ShopLookups } from './shop-lookups.js';
import { TEXT_ASSISTANT } from './text-assistant.js';
import type { TextAssistant } from './text-assistant.js';

export function assistantNotConfigured(): ProblemException {
  return new ProblemException(HttpStatus.SERVICE_UNAVAILABLE, {
    code: 'assistant_not_configured',
    detail: 'The helper is not set up for this shop.',
  });
}

/** The staff's helper (#549, ADR 0038): answers from the guide, and keeps no conversation. */
@Injectable()
export class AssistantService {
  constructor(
    @Inject(TEXT_ASSISTANT) private readonly assistant: TextAssistant | undefined,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
    @Inject(RequestsService) private readonly requests: RequestsService,
    @Inject(ShopLookups) private readonly lookups: ShopLookups,
  ) {}

  status(user: User): AssistantStatus {
    return {
      available: this.assistant !== undefined,
      requests: this.requests.accessOf(user) === 'send',
    };
  }

  /** The answer as it is written, one JSON event a line. */
  async ask({ page, messages }: AssistantQuestion, user: User): Promise<Readable> {
    const { id, role, locale } = user;
    const language = guideLanguage(locale);
    if (this.assistant === undefined) {
      throw assistantNotConfigured();
    }
    await this.limiter.consume(RATE_LIMITS.assistantQuestionsPerUser, id);
    const requests = this.requests.accessOf(user);
    const left = new AbortController();
    const events = this.assistant.answer({
      instructions: instructionsFor(role, language, requests),
      context: contextFor(role, language, page),
      messages,
      lookups: [openTopicLookup(role, language), ...this.lookups.for(user, page)],
      drafting: requests === 'send' ? draftingIn(language) : undefined,
      signal: left.signal,
    });
    const body = new PassThrough();
    // Also when the browser goes away: the rest of an unread answer would still be paid for. A
    // stream of its own, because `Readable.from` closes only once Claude has said its next word.
    body.once('close', () => {
      left.abort();
    });
    // Fails only when the browser went away: a failed answer is an event, not an error.
    pipeline(Readable.from(lines(events)), body).catch(() => undefined);
    return body;
  }
}

async function* lines(events: AsyncIterable<AssistantEvent>): AsyncGenerator<string> {
  for await (const event of events) yield `${JSON.stringify(event)}\n`;
}
