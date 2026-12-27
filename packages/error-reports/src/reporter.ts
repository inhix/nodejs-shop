import { createStackParser, createTransport } from '@sentry/core';
import type { ErrorEvent, StackFrame } from '@sentry/core';
import { nodeStackLineParser, ServerRuntimeClient } from '@sentry/core/server';

import type { ErrorReportSettings } from './settings.js';

export interface ErrorReport {
  /** What was thrown. Only its type, its place in the code and its `code` are sent. */
  readonly error?: unknown;
  /** Our own fixed text. Never a text made from data, nor an error's message. */
  readonly text?: string;
  readonly fatal?: boolean;
  /** Where it happened, e.g. `route: '/products/:slug'`. Only the names in `TAGS` are sent. */
  readonly tags?: Readonly<Record<string, unknown>>;
}

export interface ErrorReporter {
  report(report: ErrorReport): void;
  /** Waits until reports are out, at most `timeoutMs`. For a program about to stop. */
  flush(timeoutMs: number): Promise<void>;
}

export interface ErrorReporterOptions extends ErrorReportSettings {
  /** Which of our programs: `api`, `worker`, `storefront`, `admin`. */
  readonly app: string;
  readonly now?: () => number;
}

/** A name of ours. Eight digits in a row are not one, but could be a phone number. */
const NAME = /^(?!.*\d{8})[\w.-]{1,100}$/;

/** All the tags a report may have, and what each may look like: names and IDs, never a sentence. */
const TAGS: Readonly<Record<string, RegExp>> = {
  app: /^[a-z]{1,20}$/,
  route: /^[\w/:.[\]()@*-]{1,200}$/,
  kind: /^[a-z-]{1,40}$/,
  requestId: /^[\w-]{1,64}$/,
  queue: NAME,
  job: NAME,
  code: NAME,
  digest: /^[\w@-]{1,80}$/,
};

const SAME_ERROR_EVERY_MS = 10 * 60 * 1000;
/** Different errors remembered at once; then the memory starts anew. */
const REMEMBERED = 500;
const SEND_TIMEOUT_MS = 5000;
const MAX_CAUSES = 5;

const parseStack = createStackParser(nodeStackLineParser());

/** Reports nothing without `SENTRY_DSN`. Never throws: a failed report must not add a problem. */
export function createErrorReporter(options: ErrorReporterOptions): ErrorReporter {
  if (options.SENTRY_DSN === undefined) {
    return { report: () => undefined, flush: () => Promise.resolve() };
  }
  const now = options.now ?? Date.now;
  const client = new ServerRuntimeClient({
    dsn: options.SENTRY_DSN,
    release: options.SHOP_VERSION,
    integrations: [],
    stackParser: parseStack,
    sendClientReports: false,
    beforeSend: onlyAllowed,
    transport: (transport) =>
      createTransport(transport, async ({ body }) => {
        const answer = await fetch(transport.url, {
          method: 'POST',
          headers: transport.headers,
          body: typeof body === 'string' ? body : Uint8Array.from(body),
          signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        });
        await answer.body?.cancel();
        return {
          statusCode: answer.status,
          headers: {
            'x-sentry-rate-limits': answer.headers.get('x-sentry-rate-limits'),
            'retry-after': answer.headers.get('retry-after'),
          },
        };
      }),
  });
  client.init();

  const lastSent = new Map<string, number>();
  const isRepeat = (key: string): boolean => {
    const at = now();
    if (at - (lastSent.get(key) ?? -Infinity) < SAME_ERROR_EVERY_MS) return true;
    if (lastSent.size >= REMEMBERED) lastSent.clear();
    lastSent.set(key, at);
    return false;
  };

  return {
    report(report) {
      try {
        const values = exceptions(report);
        const top = values.at(-1);
        const { route, job } = report.tags ?? {};
        const code = codeOf(report.error);
        // Two places: every failed query ends in the same line of the database library (#686 C4).
        const frames = top?.stacktrace?.frames ?? [];
        const places = [frames.at(-1), frames.findLast((frame) => frame.in_app)].map((frame) => [
          ...[frame?.filename, frame?.lineno, frame?.colno],
        ]);
        const key = JSON.stringify([top?.type, top?.value, code, places, route, job]);
        if (isRepeat(key)) return;
        client.captureEvent({
          level: report.fatal === true ? 'fatal' : 'error',
          exception: { values },
          tags: allowedTags({ code, ...report.tags, app: options.app }),
        });
      } catch {
        // The error itself is in the log; only its report is missing.
      }
    },
    async flush(timeoutMs) {
      try {
        await client.flush(timeoutMs);
      } catch {
        // As above.
      }
    },
  };
}

interface ReportedError {
  readonly type: string;
  readonly value: string;
  readonly stacktrace?: { frames: StackFrame[] };
}

/** The error after its causes, as Sentry wants it. Our text stands where the message would be. */
function exceptions({ error, text = '' }: ErrorReport): ReportedError[] {
  const found: ReportedError[] = [];
  for (const current of withCauses(error)) {
    found.unshift({
      type: typeName(current),
      value: found.length === 0 ? text : '',
      stacktrace: { frames: framesOf(current) },
    });
  }
  return found.length > 0 ? found : [{ type: 'Error', value: text }];
}

/** The error, then what caused it, and so on. */
function withCauses(error: unknown): Error[] {
  const found: Error[] = [];
  let current = error;
  while (current instanceof Error && found.length <= MAX_CAUSES) {
    found.push(current);
    current = current.cause;
  }
  return found;
}

function typeName(error: Error): string {
  return /^(?!.*\d{8})[\w.$]{1,80}$/.test(error.name) ? error.name : 'Error';
}

/** `    at name (/app/file.js:1:2)`, or without a name. */
const PLACE = /^\s+at (?:.+ \()?(?:\/|file:|node:|webpack|\[|[A-Z]:)[^()]*:\d+:\d+\)?$/;

/**
 * Only the lines that are places in the code. An error's message comes before them and could look
 * like one, also an old message, when the error was given another after its stack was made (#686 C7):
 * so without the message, and from the end up to the first line that is no place at all.
 */
function placesOf(error: Error): string {
  const lines = (error.stack ?? '').replace(error.message, () => '').split('\n');
  const start = lines.findLastIndex((line) => !/^\s+at /.test(line)) + 1;
  return lines
    .slice(start)
    .filter((line) => PLACE.test(line))
    .join('\n');
}

function framesOf(error: Error): StackFrame[] {
  const root = `${process.cwd()}/`;
  return parseStack(placesOf(error)).map((frame) => ({
    filename: frame.filename?.replace(root, ''),
    function: frame.function,
    lineno: frame.lineno,
    colno: frame.colno,
    in_app: frame.in_app,
  }));
}

/** The first code from the error down: a failed query or `fetch` has it on its cause. */
function codeOf(error: unknown): unknown {
  return withCauses(error)
    .map((current) => ('code' in current ? current.code : undefined))
    .find((code) => typeof code === 'string');
}

function allowedTags(tags: Readonly<Record<string, unknown>>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(TAGS).flatMap(([name, form]) => {
      const value = tags[name];
      return typeof value === 'string' && form.test(value) ? [[name, value]] : [];
    }),
  );
}

/** The last step before sending: the library adds the computer's name, for example. */
function onlyAllowed(event: ErrorEvent): ErrorEvent {
  return {
    type: undefined,
    event_id: event.event_id,
    timestamp: event.timestamp,
    platform: 'node',
    level: event.level,
    release: event.release,
    exception: event.exception,
    tags: event.tags,
  };
}
