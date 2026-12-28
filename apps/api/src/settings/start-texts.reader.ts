import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { START_TEXTS_PATH, startTextsSchema } from '@shop/contracts';
import type { StartTexts } from '@shop/contracts';

import { ProblemException } from '../http/problem-details.filter.js';

/** The storefront's address; undefined when it is not set up. */
export const START_TEXTS_SOURCE = Symbol('START_TEXTS_SOURCE');

const TIMEOUT_MS = 5_000;

/**
 * The texts the shop shows until somebody edits them (#734). The storefront has them, partly in the
 * shop's own files (ADR 0045). An administrator is waiting, so it is asked at once.
 */
@Injectable()
export class StartTextsReader {
  private readonly logger = new Logger(StartTextsReader.name);

  constructor(@Inject(START_TEXTS_SOURCE) private readonly storefrontUrl: string | undefined) {}

  async read(): Promise<StartTexts> {
    try {
      if (this.storefrontUrl === undefined) throw new Error('STOREFRONT_URL is not set');
      const response = await fetch(`${this.storefrontUrl}${START_TEXTS_PATH}`, {
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`The storefront answered HTTP ${String(response.status)}`);
      return startTextsSchema.parse(await response.json());
    } catch (error) {
      this.logger.warn({ err: error }, 'The start texts of the pages could not be read');
      throw new ProblemException(HttpStatus.SERVICE_UNAVAILABLE, {
        code: 'start_texts_unavailable',
        detail: 'The shop did not give its current texts. Try again in a minute.',
      });
    }
  }
}
