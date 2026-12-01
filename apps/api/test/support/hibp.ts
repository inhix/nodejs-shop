import { createHash, randomBytes } from 'node:crypto';

import { http, HttpResponse } from 'msw/http';
import { setupServer } from 'msw/node';
import type { SetupServer } from 'msw/node';

import { HIBP_RANGE_URL } from '../../src/users/breached-passwords.js';

/**
 * Builds the SHA-1 that HIBP's range API is keyed by, to fake its answers for the breach
 * check in breached-passwords.ts. Test code only; no password is stored with it. CodeQL's
 * js/insufficient-password-hash alert on it is dismissed as a false positive.
 */
function sha1(password: string): string {
  return createHash('sha1').update(password).digest('hex').toUpperCase();
}

/**
 * HIBP's range API as docs/vendor/hibp/pwned-passwords.md describes it: one `SUFFIX:COUNT`
 * per line (uppercase hex, CRLF), plus padding lines with count 0, as `Add-Padding` asks for.
 * `breached` passwords are listed with count 3; everything else is not breached.
 */
export function hibpRange(breached: readonly string[] = []) {
  return http.get(`${HIBP_RANGE_URL}/:prefix`, ({ params }) => {
    const prefix = String(params.prefix);
    const hits = breached
      .map(sha1)
      .filter((digest) => digest.startsWith(prefix))
      .map((digest) => `${digest.slice(5)}:3`);
    const padding = Array.from(
      { length: 5 },
      () => `${randomBytes(18).toString('hex').slice(0, 35).toUpperCase()}:0`,
    );
    return HttpResponse.text([...hits, ...padding].join('\r\n'));
  });
}

/** HIBP unreachable: the connection fails. */
export const hibpUnreachable = http.get(`${HIBP_RANGE_URL}/:prefix`, () => HttpResponse.error());

/**
 * Intercepts `fetch` to HIBP; any other outgoing HTTP request fails the test. Start it after
 * Testcontainers has started its containers (MSW also intercepts Node's `http` module, which
 * Testcontainers uses to reach Docker) and close it before stopping them.
 */
export function startHibpMock(): SetupServer {
  const server = setupServer(hibpRange());
  server.listen({ onUnhandledFrame: 'error' });
  return server;
}
