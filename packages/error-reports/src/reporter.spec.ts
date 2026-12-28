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

  it('sends the code of what caused the error, as a failed query and fetch have it (#686 C4)', async () => {
    const it = reporter();
    const cause = Object.assign(new Error('x'), { code: '23505' });
    it.report({ error: new Error('x', { cause: new Error('x', { cause }) }), text: 'One' });
    await it.flush(2000);
    expect(events()[0]?.tags).toMatchObject({ code: '23505' });
  });

  it('tells errors apart that a library throws in one place (#686 C4)', async () => {
    const it = reporter();
    const query = (code: string) => {
      const error = new Error('x', { cause: Object.assign(new Error('x'), { code }) });
      // The library's line, then ours.
      return (ours: string) =>
        Object.assign(error, {
          stack: `Error: x\n    at query (/app/node_modules/orm/session.js:41:15)\n    at ${ours}`,
        });
    };
    const report = (error: Error) => {
      it.report({ error, text: 'Unhandled exception', tags: { route: '/orders' } });
    };
    report(query('23505')('save (/app/dist/orders.js:10:5)'));
    report(query('23505')('save (/app/dist/orders.js:10:5)'));
    report(query('42P01')('save (/app/dist/orders.js:10:5)'));
    report(query('23505')('save (/app/dist/orders.js:10:90)'));
    await it.flush(2000);
    expect(received).toHaveLength(3);
  });

  it('reads places only, though the stack still has an old message (#686 C7)', async () => {
    const [email = '', phone = '', name = ''] = SECRETS;
    const error = new Error(`Refused\n    at ${email}\n    at ${name} (/${phone}.js:1:2)\nend`);
    expect(error.stack).toContain(email);
    error.message = 'Refused';
    const late = new Error('x');
    late.stack = `${late.stack ?? ''}\n    at ${email}`;
    const it = reporter();
    it.report({ error, text: 'One' });
    it.report({ error: late, text: 'Two', tags: { job: '380501234567', code: '380501234567' } });
    await it.flush(2000);
    expect(received).toHaveLength(2);
    const sent = received.join('\n');
    for (const secret of [...SECRETS, '380501234567']) expect(sent).not.toContain(secret);
    expect(sent.match(/src\/reporter\.spec\.ts/g)?.length).toBeGreaterThanOrEqual(2);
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
