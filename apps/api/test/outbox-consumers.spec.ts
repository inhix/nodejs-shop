import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vitest';

import { EVENTS_WITHOUT_CONSUMER } from '../src/platform/outbox/events-without-consumer.js';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));

/** Every file under src/ whose name ends with `suffix`. */
function filesEnding(suffix: string, dir = SRC): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return filesEnding(suffix, path);
    return entry.name.endsWith(suffix) ? [path] : [];
  });
}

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

/** The event types job handlers declare as `consumes`. Constructors only keep their deps. */
async function consumedEventTypes(): Promise<Set<string>> {
  const consumed = new Set<string>();
  for (const file of filesEnding('.job.ts')) {
    const module = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
    for (const exported of Object.values(module)) {
      if (typeof exported !== 'function') continue;
      const Handler = exported as new (...args: unknown[]) => { consumes?: { type: string } };
      const handler = new Handler(...Array.from({ length: Handler.length }, () => ({})));
      if (handler.consumes !== undefined) consumed.add(handler.consumes.type);
    }
  }
  return consumed;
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
});
