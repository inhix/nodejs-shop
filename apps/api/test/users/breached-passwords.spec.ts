import { createHash } from 'node:crypto';

import { http, HttpResponse } from 'msw/http';
import type { SetupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  breachCount,
  HIBP_RANGE_URL,
  HibpPasswordChecker,
} from '../../src/users/breached-passwords.js';
import { hibpRange, hibpUnreachable, startHibpMock } from '../support/hibp.js';

describe('HibpPasswordChecker (HIBP mocked with MSW)', () => {
  let server: SetupServer;
  const checker = new HibpPasswordChecker();

  beforeAll(() => {
    server = startHibpMock();
  });

  afterEach(() => {
    server.resetHandlers();
  });

  afterAll(() => {
    server.close();
  });

  it('reports a breached password', async () => {
    server.use(hibpRange(['breached example phrase']));
    expect(await checker.isBreached('breached example phrase')).toBe(true);
  });

  it('reports other passwords as not breached', async () => {
    server.use(hibpRange(['breached example phrase']));
    expect(await checker.isBreached('a long unusual passphrase 42')).toBe(false);
  });

  it('sends only the 5-character SHA-1 prefix, with padding and a generic user agent', async () => {
    const seen: Request[] = [];
    server.use(
      http.get(`${HIBP_RANGE_URL}/:prefix`, ({ request }) => {
        seen.push(request);
        return HttpResponse.text('');
      }),
    );
    await checker.isBreached('breached example phrase');
    const digest = createHash('sha1').update('breached example phrase').digest('hex').toUpperCase();
    expect(seen.map((request) => request.url)).toEqual([`${HIBP_RANGE_URL}/${digest.slice(0, 5)}`]);
    expect(seen[0]?.headers.get('add-padding')).toBe('true');
    expect(seen[0]?.headers.get('user-agent')).toBe('shop-api');
  });

  it.each([
    ['is unreachable', hibpUnreachable],
    [
      'answers 503',
      http.get(`${HIBP_RANGE_URL}/:prefix`, () => new HttpResponse(null, { status: 503 })),
    ],
  ])('fails open when HIBP %s', async (_name, handler) => {
    server.use(handler);
    expect(await checker.isBreached('breached example phrase')).toBe(false);
  });

  it('fails open when HIBP does not answer within 2 seconds', async () => {
    server.use(
      http.get(`${HIBP_RANGE_URL}/:prefix`, async () => {
        // Longer than the client's 2-second timeout.
        await new Promise((resolve) => setTimeout(resolve, 5_000));
        return HttpResponse.text('');
      }),
    );
    const started = Date.now();
    expect(await checker.isBreached('breached example phrase')).toBe(false);
    // It waited for the timeout, rather than failing on something else first.
    expect(Date.now() - started).toBeGreaterThanOrEqual(1_900);
    expect(Date.now() - started).toBeLessThan(3_000);
  }, 5_000);
});

describe('breachCount', () => {
  const body = 'ABC:3\r\n0018A45C4D1DEF81644B54AB7F969B88D65:0\r\nDEF:12';

  it('reads the count of a listed suffix', () => {
    expect(breachCount(body, 'DEF')).toBe(12);
    expect(breachCount(body, 'ABC')).toBe(3);
  });

  it('treats padding (count 0) and missing suffixes as not breached', () => {
    expect(breachCount(body, '0018A45C4D1DEF81644B54AB7F969B88D65')).toBe(0);
    expect(breachCount(body, 'FFF')).toBe(0);
  });
});
