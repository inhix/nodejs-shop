import { describe, expect, it } from 'vitest';

import type { OutboxRelay } from '../platform/outbox/outbox-relay.js';
import type { JobRunner } from '../platform/queue/job-runner.js';
import { WorkerLifecycle } from './worker-lifecycle.js';

/** Fakes that record the order in which the lifecycle calls them. */
function parts() {
  const calls: string[] = [];
  const runner = {
    start: () => {
      calls.push('runner.start');
      return Promise.resolve();
    },
    close: () => {
      calls.push('runner.close');
      return Promise.resolve();
    },
  } as unknown as JobRunner;
  const relay = {
    start: () => {
      calls.push('relay.start');
    },
    stop: () => {
      calls.push('relay.stop');
      return Promise.resolve();
    },
  } as unknown as OutboxRelay;
  return { calls, lifecycle: new WorkerLifecycle(runner, relay) };
}

// The relay adds jobs through the runner's queues: it must never run while they are closed.
describe('WorkerLifecycle', () => {
  it('starts the runner before the relay', async () => {
    const { calls, lifecycle } = parts();
    await lifecycle.start();
    expect(calls).toEqual(['runner.start', 'relay.start']);
  });

  it('does not start the relay when shutdown began while the runner was starting (#198 L8)', async () => {
    const calls: string[] = [];
    let runnerStarted: () => void = () => undefined;
    const runner = {
      start: () =>
        new Promise<void>((resolve) => {
          calls.push('runner.start');
          runnerStarted = resolve;
        }),
      close: () => {
        calls.push('runner.close');
        return Promise.resolve();
      },
    } as unknown as JobRunner;
    const relay = {
      start: () => {
        calls.push('relay.start');
      },
      stop: () => {
        calls.push('relay.stop');
        return Promise.resolve();
      },
    } as unknown as OutboxRelay;
    const lifecycle = new WorkerLifecycle(runner, relay);

    const starting = lifecycle.start();
    await lifecycle.beforeApplicationShutdown();
    runnerStarted();
    await starting;

    expect(calls).toEqual(['runner.start', 'relay.stop', 'runner.close']);
  });

  it('starts its startup tasks after the relay, without waiting for them (#241)', async () => {
    const { calls } = parts();
    const runner = {
      start: () => {
        calls.push('runner.start');
        return Promise.resolve();
      },
    } as unknown as JobRunner;
    const relay = {
      start: () => {
        calls.push('relay.start');
      },
    } as unknown as OutboxRelay;
    let finish: () => void = () => undefined;
    const lifecycle = new WorkerLifecycle(runner, relay, [
      () => {
        calls.push('task.start');
        // A task that waits for Redis must not hold up the worker's start.
        return new Promise<void>((resolve) => {
          finish = resolve;
        });
      },
      () => {
        calls.push('failing.start');
        return Promise.reject(new Error('the task logs its own failures'));
      },
    ]);

    await lifecycle.start();

    expect(calls).toEqual(['runner.start', 'relay.start', 'task.start', 'failing.start']);
    finish();
  });

  it('stops the relay before closing the runner', async () => {
    const { calls, lifecycle } = parts();
    await lifecycle.beforeApplicationShutdown();
    expect(calls).toEqual(['relay.stop', 'runner.close']);
  });
});
