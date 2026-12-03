import { stdSerializers } from 'pino';

/**
 * Headers worth logging with a request. An allow-list, not a deny-list: a header added later
 * (an API key, a webhook signature) is never logged by accident (#100).
 */
const LOGGED_HEADERS = ['user-agent', 'content-type', 'content-length', 'host'] as const;

interface SerializedRequest {
  readonly id?: unknown;
  readonly method?: unknown;
  readonly url?: unknown;
  readonly headers?: Readonly<Record<string, unknown>>;
  readonly remoteAddress?: unknown;
  readonly remotePort?: unknown;
}

/**
 * pino's `req` serializer for request logs. The URL loses its query string, which can hold an
 * email being searched for or a customer's search terms (CLAUDE.md: never log full PII); the
 * route and the request ID are enough to find a request. pino-http passes requests through
 * pino's own serializer first, so this takes that output.
 */
export function serializeRequest(value: unknown): Record<string, unknown> {
  const request = (
    value !== null && typeof value === 'object' && 'method' in value
      ? value
      : stdSerializers.req(value as Parameters<typeof stdSerializers.req>[0])
  ) as SerializedRequest;
  const url = typeof request.url === 'string' ? (request.url.split('?')[0] ?? '') : undefined;
  const headers = request.headers ?? {};
  return {
    id: request.id,
    method: request.method,
    url,
    headers: Object.fromEntries(
      LOGGED_HEADERS.filter((name) => headers[name] !== undefined).map((name) => [
        name,
        headers[name],
      ]),
    ),
    remoteAddress: request.remoteAddress,
    remotePort: request.remotePort,
  };
}
