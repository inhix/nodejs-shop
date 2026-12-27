import { STATUS_CODES } from 'node:http';

import { Catch, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';

import type { ProblemDetails } from '@shop/contracts';

import { isDatabaseBusy } from '../database/errors.js';

export interface ProblemOptions {
  /** Machine-readable `code`; defaults to the status phrase in snake_case (`not_found`). */
  readonly code?: string;
  /** Sent as `detail` on client errors. Never put internals here. */
  readonly detail?: string;
  /** Extra members, e.g. `checks`. They cannot replace the standard members. */
  readonly extensions?: Readonly<Record<string, unknown>>;
  /** Response headers, e.g. `WWW-Authenticate` on a 401. */
  readonly headers?: Readonly<Record<string, string>>;
}

/**
 * A deliberate error response. It is part of normal operation (e.g. readiness reporting
 * 503, a validation failure), so the filter does not log it as unhandled.
 */
export class ProblemException extends HttpException {
  readonly code: string | undefined;
  readonly extensions: Readonly<Record<string, unknown>>;
  readonly headers: Readonly<Record<string, string>>;

  constructor(status: HttpStatus, options: ProblemOptions = {}) {
    super(options.detail ?? statusTitle(status), status);
    this.code = options.code;
    this.extensions = options.extensions ?? {};
    this.headers = options.headers ?? {};
  }
}

/** Members the filter sets itself; an extension with one of these names is dropped. */
const RESERVED_MEMBERS = new Set([
  'type',
  'title',
  'status',
  'code',
  'instance',
  'detail',
  'requestId',
]);

function statusTitle(status: number): string {
  return STATUS_CODES[status] ?? 'Error';
}

/** `Unsupported Media Type` -> `unsupported_media_type`. */
export function defaultProblemCode(status: number): string {
  return statusTitle(status)
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '_')
    .replaceAll(/^_+|_+$/g, '');
}

/**
 * Fastify's own client errors (malformed JSON 400, body too large 413, unsupported media
 * type 415) arrive here as HttpExceptions: Nest's Fastify adapter maps them (`mapException`).
 */
export function toProblemDetails(
  exception: unknown,
  url: string,
  requestId: string | undefined,
): ProblemDetails {
  const status =
    exception instanceof HttpException ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;
  const code = exception instanceof ProblemException ? exception.code : undefined;
  const extensions =
    exception instanceof ProblemException
      ? Object.fromEntries(
          Object.entries(exception.extensions).filter(([name]) => !RESERVED_MEMBERS.has(name)),
        )
      : {};
  // The path only: a query can hold an email being searched for or a customer's search words,
  // and whoever logs this body (the Next.js servers) would keep them; the request ID already
  // identifies the occurrence (#141).
  const path = url.split('?')[0] ?? url;
  const problem: ProblemDetails = {
    // Standard members come only from the filter: an extension cannot slip a `detail` into a
    // 5xx or replace the request ID (#100).
    ...extensions,
    type: 'about:blank',
    title: statusTitle(status),
    status,
    code: code ?? defaultProblemCode(status),
    instance: path,
  };
  // Client errors explain themselves; server errors never expose internals. Framework messages
  // repeat the URL ("Cannot GET /x?q=…"), so it is cut to the path there too.
  if (exception instanceof HttpException && status < 500) {
    problem.detail = exception.message.replaceAll(url, path);
  }
  if (requestId !== undefined) {
    problem.requestId = requestId;
  }
  return problem;
}

/** Answers that turn someone away: worth a reason in the log. */
const REFUSALS: ReadonlySet<number> = new Set([
  HttpStatus.UNAUTHORIZED,
  HttpStatus.FORBIDDEN,
  HttpStatus.TOO_MANY_REQUESTS,
]);

@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  private readonly logger = new Logger(ProblemDetailsFilter.name);

  catch(caught: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<FastifyRequest>();
    const reply = http.getResponse<FastifyReply>();

    // A timeout, a deadlock or a full pool is load, not a bug: answer 503 and let the client retry.
    let exception = caught;
    if (isDatabaseBusy(caught)) {
      this.logger.warn({ err: caught }, 'Database busy: request ended');
      exception = new ProblemException(HttpStatus.SERVICE_UNAVAILABLE, {
        code: 'database_busy',
        headers: { 'Retry-After': '5' },
      });
    }

    const problem = toProblemDetails(exception, request.url, request.id);

    if (problem.status >= 500 && !(exception instanceof ProblemException)) {
      // The route's pattern (`/orders/:id`), never the address, for the error report.
      this.logger.error({ err: exception, route: request.routeOptions.url }, 'Unhandled exception');
    }

    // The request line has the status only; the code says why: an ended session, a missing second
    // factor, a limit (#588). Not the detail, which can repeat what was sent.
    if (REFUSALS.has(problem.status)) {
      this.logger.log({ status: problem.status, code: problem.code }, 'Request refused');
    }

    if (exception instanceof ProblemException) void reply.headers(exception.headers);
    void reply
      .status(problem.status)
      .header('content-type', 'application/problem+json')
      .send(problem);
  }
}
