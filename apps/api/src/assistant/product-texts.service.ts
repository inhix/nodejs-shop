import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { ProductText, ProductTextRequest, User } from '@shop/contracts';

import { ProblemException } from '../http/problem-details.filter.js';
import { RATE_LIMITS } from '../http/rate-limit/policies.js';
import { RateLimiter } from '../http/rate-limit/rate-limiter.js';
import { assistantNotConfigured } from './assistant.service.js';
import {
  PRODUCT_TEXT_RULES,
  productTextShape,
  productTextTask,
  withImagesOf,
} from './product-text-prompt.js';
import { TEXT_ASSISTANT } from './text-assistant.js';
import type { TextAssistant } from './text-assistant.js';

/** Suggests product texts (#563, ADR 0038). It saves nothing: staff save the form themselves. */
@Injectable()
export class ProductTextsService {
  constructor(
    @Inject(TEXT_ASSISTANT) private readonly assistant: TextAssistant | undefined,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
  ) {}

  async suggest(request: ProductTextRequest, { id }: User): Promise<ProductText> {
    if (this.assistant === undefined) throw assistantNotConfigured();
    await this.limiter.consume(RATE_LIMITS.productTextsPerUser, id);
    const written = await this.assistant.compose({
      instructions: PRODUCT_TEXT_RULES,
      task: productTextTask(request),
      schema: productTextShape(request),
    });
    if (written.ok) {
      const { description } = written.value;
      if (description === undefined || request.action === 'write') return written.value;
      return { ...written.value, description: withImagesOf(request.description, description) };
    }
    if (written.reason === 'unavailable') {
      throw new ProblemException(HttpStatus.SERVICE_UNAVAILABLE, {
        code: 'assistant_unavailable',
        detail: 'The helper did not answer.',
      });
    }
    throw new ProblemException(
      HttpStatus.UNPROCESSABLE_ENTITY,
      written.reason === 'refused'
        ? { code: 'text_refused', detail: 'The model declined to write this text.' }
        : { code: 'text_too_long', detail: 'The text is too long for the helper.' },
    );
  }
}
