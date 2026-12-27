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

/** All the tags a report may have, and what each may look like: names and IDs, never a sentence. */
const TAGS: Readonly<Record<string, RegExp>> = {
  app: /^[a-z]{1,20}$/,
  route: /^[\w/:.[\]()@*-]{1,200}$/,
  kind: /^[a-z-]{1,40}$/,
  requestId: /^[\w-]{1,64}$/,
  queue: /^[\w.-]{1,60}$/,
  job: /^[\w.-]{1,100}$/,
  code: /^\w{1,60}$/,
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
        const place = top?.stacktrace?.frames.at(-1);
        const { route, job } = report.tags ?? {};
        const key = JSON.stringify([
          ...[top?.type, top?.value, place?.filename, place?.lineno, route, job],
        ]);
        if (isRepeat(key)) return;
        client.captureEvent({
          level: report.fatal === true ? 'fatal' : 'error',
          exception: { values },
          tags: allowedTags({ code: codeOf(report.error), ...report.tags, app: options.app }),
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
  let current = error;
  while (current instanceof Error && found.length <= MAX_CAUSES) {
    found.unshift({
      type: typeName(current),
      value: found.length === 0 ? text : '',
      stacktrace: { frames: framesOf(current) },
    });
    current = current.cause;
  }
  return found.length > 0 ? found : [{ type: 'Error', value: text }];
}

function typeName(error: Error): string {
  return /^[\w.$]{1,80}$/.test(error.name) ? error.name : 'Error';
}

/** Without the message, whose lines could look like places in the code. */
function framesOf(error: Error): StackFrame[] {
  const root = `${process.cwd()}/`;
  return parseStack((error.stack ?? '').replace(error.message, () => '')).map((frame) => ({
    filename: frame.filename?.replace(root, ''),
    function: frame.function,
    lineno: frame.lineno,
    colno: frame.colno,
    in_app: frame.in_app,
  }));
}

function codeOf(error: unknown): unknown {
  return error instanceof Error && 'code' in error ? error.code : undefined;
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
