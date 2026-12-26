import { createHash } from 'node:crypto';

import { http, HttpResponse } from 'msw/http';
import type { SetupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  breachCount,
  HIBP_RANGE_URL,
  HIBP_TIMEOUT_MS,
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
    expect(await checker.check('breached example phrase')).toBe('breached');
  });

  it('knows the most used passwords without asking, so also while HIBP is down (#593)', async () => {
    server.use(hibpUnreachable);
    expect(await checker.check('Password123')).toBe('breached');
    expect(await checker.check('a long unusual passphrase 42')).toBe('unavailable');
  });

  it('reports other passwords as not breached', async () => {
    server.use(hibpRange(['breached example phrase']));
    expect(await checker.check('a long unusual passphrase 42')).toBe('not_breached');
  });

  it('sends only the 5-character SHA-1 prefix, with padding and a generic user agent', async () => {
    const seen: Request[] = [];
    server.use(
      http.get(`${HIBP_RANGE_URL}/:prefix`, ({ request }) => {
        seen.push(request);
        return HttpResponse.text('');
      }),
    );
    await checker.check('breached example phrase');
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
  ])('reports the check as unavailable when HIBP %s (#145)', async (_name, handler) => {
    server.use(handler);
    expect(await checker.check('breached example phrase')).toBe('unavailable');
  });

  it('reports the check as unavailable when HIBP does not answer in time (#145)', async () => {
    server.use(
      http.get(`${HIBP_RANGE_URL}/:prefix`, async () => {
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        return HttpResponse.text('');
      }),
    );
    // The production timeout is HIBP_TIMEOUT_MS (2 s); a short one keeps the test fast.
    const impatient = new HibpPasswordChecker(200);
    const started = Date.now();
    expect(await impatient.check('breached example phrase')).toBe('unavailable');
    // It waited for the timeout, rather than failing on something else first.
    expect(Date.now() - started).toBeGreaterThanOrEqual(180);
    expect(Date.now() - started).toBeLessThan(1_500);
    expect(HIBP_TIMEOUT_MS).toBe(2_000);
  });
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
