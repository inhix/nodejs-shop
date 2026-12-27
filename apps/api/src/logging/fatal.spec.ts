import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { DrizzleQueryError } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConfigValidationError } from '../config/config.js';
import { createFatalLogger, exitOnFatal, handleFatalErrors, runProcess } from './fatal.js';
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

describe('runProcess', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('reports why the program could not start before it exits', async () => {
    const received: string[] = [];
    const server = createServer((request, response) => {
      request.on('data', (chunk: Buffer) => received.push(chunk.toString()));
      request.on('end', () => response.end('{}'));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const { port } = server.address() as AddressInfo;
    vi.stubEnv('SENTRY_DSN', `http://key@127.0.0.1:${String(port)}/1`);
    vi.spyOn(process, 'on').mockReturnThis(); // the test's own process keeps its handlers
    const exit = vi.spyOn(process, 'exit');
    const receivedAtExit = new Promise<string>((done) => {
      exit.mockImplementation((() => {
        done(received.join(''));
      }) as never);
    });

    await runProcess('worker', () => Promise.reject(new Error('password "secret" is wrong')));
    const report = await receivedAtExit;
    expect(exit).toHaveBeenCalledWith(1);
    expect(report).toContain('Process is exiting after a fatal error');
    expect(report).toContain('"app":"worker"');
    expect(report).not.toContain('secret');
    await new Promise((done) => server.close(done));
  });
});
