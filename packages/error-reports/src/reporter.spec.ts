import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { hostname } from 'node:os';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createErrorReporter } from './reporter.js';

// A real server stands in for Sentry: what counts is what leaves this computer.
let received: string[] = [];
const server = createServer((request, response) => {
  let body = '';
  request.on('data', (chunk: Buffer) => (body += chunk.toString()));
  request.on('end', () => {
    received.push(body);
    response.end('{}');
  });
});

beforeEach(async () => {
  received = [];
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
});
afterEach(async () => {
  await new Promise((done) => server.close(done));
});

function reporter(now?: () => number) {
  const { port } = server.address() as AddressInfo;
  return createErrorReporter({
    SENTRY_DSN: `http://key@127.0.0.1:${String(port)}/7`,
    SHOP_VERSION: 'v1.4.0',
    app: 'api',
    ...(now && { now }),
  });
}

/** The event is the third line: the envelope's header, the item's header, the item. */
function events() {
  return received.map((body) => JSON.parse(body.split('\n')[2] ?? '') as Record<string, unknown>);
}

const SECRETS = ['olena@example.com', '+380501234567', 'Олена Коваль', 'вул. Садова 5'];

class PaymentError extends Error {
  override readonly name = 'PaymentError';
  readonly code = 'ECONNRESET';
  readonly customer = SECRETS[0];
}

describe('createErrorReporter', () => {
  it('sends exactly what finds the error', async () => {
    const it = reporter();
    it.report({
      error: new PaymentError('no answer'),
      text: 'Unhandled exception',
      tags: { route: '/orders/:id', requestId: 'req-1' },
    });
    await it.flush(2000);

    const [event] = events();
    expect(Object.keys(event ?? {}).sort()).toEqual(
      ['event_id', 'exception', 'level', 'platform', 'release', 'tags', 'timestamp'].sort(),
    );
    expect(event).toMatchObject({
      level: 'error',
      release: 'v1.4.0',
      tags: { app: 'api', route: '/orders/:id', requestId: 'req-1', code: 'ECONNRESET' },
      exception: { values: [{ type: 'PaymentError', value: 'Unhandled exception' }] },
    });
    expect(JSON.stringify(event)).toContain('src/reporter.spec.ts');
  });

  it('sends nothing a customer typed, wherever it hides', async () => {
    const [email = '', phone = '', name = '', address = ''] = SECRETS;
    const error = new PaymentError(`${email}\n    at ${name} (/${phone}.js:1:2)`, {
      cause: new Error(`Key (email)=(${email}) already exists`),
    });
    const odd = new Error('x');
    odd.name = name;
    Object.assign(odd, { code: address });
    const it = reporter();
    it.report({ error, text: 'One', tags: { route: `/search?q=${name}`, job: phone, email } });
    it.report({ error: odd, text: 'Two', tags: { requestId: address } });
    it.report({ error: email, text: 'Three' });
    await it.flush(2000);

    expect(received).toHaveLength(3);
    const sent = received.join('\n');
    for (const secret of [...SECRETS, 'already exists', hostname()]) {
      expect(sent).not.toContain(secret);
    }
  });

  it('sends the same error once in ten minutes, and others at once', async () => {
    let time = 0;
    const it = reporter(() => time);
    const error = new Error('x');
    const report = () => {
      it.report({ error, text: 'Same' });
    };
    report();
    report();
    it.report({ error, text: 'Other' });
    time = 10 * 60 * 1000 - 1;
    report();
    time += 1;
    report();
    await it.flush(2000);
    expect(received).toHaveLength(3);
  });

  it('never throws, also when nobody answers', async () => {
    const it = createErrorReporter({ SENTRY_DSN: 'http://key@127.0.0.1:1/7', app: 'api' });
    expect(() => {
      it.report({ error: new Error('x') });
      it.report({
        error: Object.defineProperty(new Error('x'), 'stack', {
          get: () => {
            throw new Error('no stack');
          },
        }),
      });
    }).not.toThrow();
    await expect(it.flush(500)).resolves.toBeUndefined();
  });

  it('does nothing without an address', async () => {
    const it = createErrorReporter({ app: 'api' });
    it.report({ error: new Error('x') });
    await it.flush(10);
    expect(received).toEqual([]);
  });
});
