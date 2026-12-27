import type { ErrorReport } from '@shop/error-reports';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';

import { reportLoggedErrors } from './report-errors.js';

function setUp() {
  const reports: ErrorReport[] = [];
  const lines: string[] = [];
  const reporter = {
    report: (report: ErrorReport) => void reports.push(report),
    flush: () => Promise.resolve(),
  };
  const logger = pino(
    { level: 'trace', hooks: { logMethod: reportLoggedErrors(reporter) } },
    { write: (line: string) => void lines.push(line) },
  );
  return { logger, reports, lines };
}

describe('reportLoggedErrors', () => {
  it('reports an error with our text and where it happened, and still logs it', () => {
    const { logger, reports, lines } = setUp();
    const error = new Error('x');
    logger
      .child({ req: { id: 'req-1', url: '/orders/1' } })
      .error({ err: error, route: '/orders/:id', context: 'Filter' }, 'Unhandled exception');
    expect(reports).toEqual([
      expect.objectContaining({ error, text: 'Unhandled exception', fatal: false }),
    ]);
    expect(reports[0]?.tags).toMatchObject({ requestId: 'req-1', route: '/orders/:id' });
    expect(lines).toHaveLength(1);
  });

  it('names the job, and its request when the job says so', () => {
    const { logger, reports } = setUp();
    logger.child({ job: 'payments.reconcile' }).error({ requestId: 'req-2' }, 'Refund refused');
    expect(reports[0]?.tags).toMatchObject({ job: 'payments.reconcile', requestId: 'req-2' });
  });

  it('reports the end of the program as fatal', () => {
    const { logger, reports } = setUp();
    logger.fatal({ event: 'bootstrap_failed' }, 'Process is exiting');
    expect(reports[0]).toMatchObject({ fatal: true, text: 'Process is exiting' });
  });

  it('withholds the text of a library, which can quote anything', () => {
    const { logger, reports } = setUp();
    logger.error({ context: 'ExceptionHandler' }, 'Invalid value olena@example.com');
    expect(reports.map(({ text }) => text)).toEqual([
      'A library logged an error: ExceptionHandler',
    ]);
  });

  it('reports neither warnings nor the line of a failed request', () => {
    const { logger, reports, lines } = setUp();
    logger.warn({ err: new Error('x') }, 'Job attempt failed; it will be retried');
    logger.error({ res: { statusCode: 500 }, err: new Error('x') }, 'request errored');
    expect(reports).toEqual([]);
    expect(lines).toHaveLength(2);
  });
});
