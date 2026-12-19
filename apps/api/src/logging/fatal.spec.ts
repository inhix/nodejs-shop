import { EventEmitter } from 'node:events';

import { DrizzleQueryError } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { ConfigValidationError } from '../config/config.js';
import { createFatalLogger, exitOnFatal, handleFatalErrors } from './fatal.js';
import type { FatalProcess } from './fatal.js';

/** A logger whose JSON lines are collected, parsed. */
function capture() {
  const lines: string[] = [];
  const logger = createFatalLogger({ write: (line: string) => void lines.push(line) });
  const records = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  return { logger, lines, records };
}

/** A stand-in for `process` that records exit codes instead of exiting. */
class FakeProcess extends EventEmitter implements FatalProcess {
  readonly exitCodes: number[] = [];

  exit(code: number): void {
    this.exitCodes.push(code);
  }
}

describe('exitOnFatal', () => {
  it('logs one fatal JSON line with the event and the error, then exits with 1', () => {
    const { logger, records } = capture();
    const codes: number[] = [];
    exitOnFatal(logger, 'bootstrap_failed', new Error('listen EADDRINUSE'), (code) =>
      codes.push(code),
    );
    expect(codes).toEqual([1]);
    expect(records()).toEqual([
      expect.objectContaining({
        level: 60,
        event: 'bootstrap_failed',
        msg: 'Process is exiting after a fatal error',
        err: expect.objectContaining({ type: 'Error', message: 'listen EADDRINUSE' }) as unknown,
      }),
    ]);
  });

  it('logs which variables of an invalid config are wrong, not their values', () => {
    const { logger, records } = capture();
    const error = new ConfigValidationError(['DATABASE_URL: Invalid URL']);
    exitOnFatal(logger, 'bootstrap_failed', error, () => undefined);
    expect(records()[0]?.err).toMatchObject({
      type: 'ConfigValidationError',
      issues: ['DATABASE_URL: Invalid URL'],
    });
  });

  it("drops a failed query's values, through the app's error serializer", () => {
    const { logger, lines } = capture();
    const query = new DrizzleQueryError('select 1 where "email" = $1', ['someone@example.com']);
    exitOnFatal(logger, 'uncaught_exception', query, () => undefined);
    expect(lines.join('')).toContain('Failed query: select 1');
    expect(lines.join('')).not.toContain('someone@example.com');
  });

  it('logs only the type of a thrown value that is not an error', () => {
    const { logger, lines, records } = capture();
    exitOnFatal(logger, 'unhandled_rejection', { token: 'secret-token' }, () => undefined);
    exitOnFatal(logger, 'unhandled_rejection', null, () => undefined);
    expect(lines.join('')).not.toContain('secret-token');
    expect(records().map((record) => record.thrownType)).toEqual(['object', 'null']);
  });
});

describe('handleFatalErrors', () => {
  it.each([
    ['uncaughtException', 'uncaught_exception'],
    ['unhandledRejection', 'unhandled_rejection'],
  ] as const)('logs %s as %s and exits with 1', (nodeEvent, event) => {
    const { logger, records } = capture();
    const target = new FakeProcess();
    handleFatalErrors(logger, target);
    target.emit(nodeEvent, new TypeError('boom'));
    expect(target.exitCodes).toEqual([1]);
    expect(records()).toEqual([
      expect.objectContaining({
        event,
        err: expect.objectContaining({ type: 'TypeError', message: 'boom' }) as unknown,
      }),
    ]);
  });
});
