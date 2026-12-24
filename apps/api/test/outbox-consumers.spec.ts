import { pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vitest';

import { EVENTS_WITHOUT_CONSUMER } from '../src/platform/outbox/events-without-consumer.js';
import { parseConfig } from '../src/config/config.js';
import { JOB_HANDLERS, WorkerModule } from '../src/worker/worker.module.js';
import { UNUSED_STORAGE } from './support/config.js';
import { filesEnding } from './support/source-files.js';

/** An outbox event definition (`defineEvent`), wherever it is exported, nested in records too. */
function eventTypesIn(value: unknown, found = new Set<string>()): Set<string> {
  if (typeof value !== 'object' || value === null) return found;
  if ('type' in value && 'schema' in value && typeof value.type === 'string') {
    found.add(value.type);
    return found;
  }
  for (const nested of Object.values(value)) eventTypesIn(nested, found);
  return found;
}

async function definedEventTypes(): Promise<Set<string>> {
  const found = new Set<string>();
  for (const file of filesEnding('.events.ts')) {
    eventTypesIn(await import(pathToFileURL(file).href), found);
  }
  return found;
}

type Handler = new (...args: unknown[]) => { consumes?: { type: string }; schedule?: unknown };

/** Every class a `*.job.ts` file exports. Constructors only keep their deps. */
async function jobHandlers(): Promise<{ Handler: Handler; handler: InstanceType<Handler> }[]> {
  const found: { Handler: Handler; handler: InstanceType<Handler> }[] = [];
  for (const file of filesEnding('.job.ts')) {
    const module = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
    for (const exported of Object.values(module)) {
      if (typeof exported !== 'function') continue;
      const Handler = exported as Handler;
      const handler = new Handler(...Array.from({ length: Handler.length }, () => ({})));
      found.push({ Handler, handler });
    }
  }
  return found;
}

/** The event types job handlers declare as `consumes`. */
async function consumedEventTypes(): Promise<Set<string>> {
  return new Set((await jobHandlers()).flatMap(({ handler }) => handler.consumes?.type ?? []));
}

// #185 J1, ADR 0018: an event nobody consumes is lost, so every one must be either consumed or
// knowingly listed, and the list must be empty before launch (#184).
describe('outbox events and their consumers', () => {
  it('every event type is consumed by a job, or listed as having no consumer yet', async () => {
    const defined = await definedEventTypes();
    const consumed = await consumedEventTypes();

    expect(defined.size).toBeGreaterThan(10);
    const unaccounted = [...defined].filter(
      (type) => !consumed.has(type) && !EVENTS_WITHOUT_CONSUMER.has(type),
    );
    expect(unaccounted).toEqual([]);
  });

  it('lists only event types that exist and that nothing consumes', async () => {
    const defined = await definedEventTypes();
    const consumed = await consumedEventTypes();

    expect([...EVENTS_WITHOUT_CONSUMER].filter((type) => !defined.has(type))).toEqual([]);
    expect([...EVENTS_WITHOUT_CONSUMER].filter((type) => consumed.has(type))).toEqual([]);
    // Today's one consumer (#228; #202 before it), so the discovery itself is shown to work.
    expect(consumed).toContain('payment.failed');
  });

  // A job left out of the list never runs, and its event counts as published (#423 TM1).
  it('every job with an event or a schedule is registered in the worker', async () => {
    const config = parseConfig({
      ...UNUSED_STORAGE,
      NODE_ENV: 'test',
      DATABASE_URL: 'postgres://unused:unused@127.0.0.1:1/unused',
      REDIS_URL: 'redis://127.0.0.1:1',
    });
    const list = (WorkerModule.forRoot(config).providers ?? []).find(
      (provider) => 'provide' in provider && provider.provide === JOB_HANDLERS,
    );
    const registered = new Set<unknown>(
      list !== undefined && 'inject' in list ? list.inject : undefined,
    );

    const missing: string[] = [];
    for (const { Handler, handler } of await jobHandlers()) {
      const runs = handler.consumes !== undefined || handler.schedule !== undefined;
      if (runs && !registered.has(Handler)) missing.push(Handler.name);
    }
    expect(missing).toEqual([]);
    expect(registered.size).toBeGreaterThan(30);
  });
});
