import { UnrecoverableError } from 'bullmq';
import { describe, expect, it } from 'vitest';

import { isFinalFailure } from './job-runner.js';

const job = (attemptsMade: number, finishedOn?: number) => ({
  opts: { attempts: 8 },
  attemptsMade,
  finishedOn,
});

describe('isFinalFailure (#183 I8)', () => {
  it('is final when out of attempts, unrecoverable, or finished by BullMQ', () => {
    expect(isFinalFailure(job(8), new Error('x'))).toBe(true);
    expect(isFinalFailure(job(1), new UnrecoverableError('x'))).toBe(true);
    // Stalled too often: BullMQ fails it for good with attempts to spare.
    expect(
      isFinalFailure(job(1, Date.now()), new Error('job stalled more than allowable limit')),
    ).toBe(true);
  });

  it('is not final while attempts remain and BullMQ will retry', () => {
    expect(isFinalFailure(job(1), new Error('x'))).toBe(false);
  });
});
