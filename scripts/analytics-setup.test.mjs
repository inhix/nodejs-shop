import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { text } from 'node:stream/consumers';
import { beforeEach, test } from 'node:test';

import { setUpAnalytics } from './analytics-setup.mjs';

const SITE = '0193b6d0-0000-4000-8000-000000000001';

/**
 * @typedef {object} Sent What the command sends, all kinds in one.
 * @property {string} [password]
 * @property {string} [domain]
 * @property {string} [name]
 * @property {{ steps: { value: string }[] }} [parameters]
 */
/** @type {{ sites: Sent[], funnels: Sent[] }} */
const umami = { sites: [], funnels: [] };

/**
 * Umami, as far as the command uses it.
 * @param {import('node:http').IncomingMessage} request
 * @returns {Promise<[status: number, body: unknown]>}
 */
async function answer(request) {
  const path = request.url?.split('?')[0];
  const sent = await text(request);
  /** @type {unknown} */
  const parsed = sent === '' ? {} : JSON.parse(sent);
  const body = /** @type {Sent} */ (parsed);
  if (path === '/api/auth/login') {
    return body.password === 'right' ? [200, { token: 't' }] : [401, {}];
  }
  if (request.headers.authorization !== 'Bearer t') return [401, {}];
  const list = path === '/api/websites' ? umami.sites : umami.funnels;
  if (request.method === 'GET') return [200, { data: list }];
  const made = { id: SITE, ...body };
  list.push(made);
  return [200, made];
}

const server = createServer((request, response) => {
  void answer(request).then(([status, body]) => {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(body));
  });
});

/** @type {string} */
const url = await new Promise((resolve) => {
  server.listen(0, '127.0.0.1', () => {
    const address = server.address();
    assert(address !== null && typeof address === 'object');
    resolve(`http://127.0.0.1:${String(address.port)}/`);
  });
});
server.unref();

const settings = { user: 'admin', password: 'right', name: 'Магазин', domain: 'shop.example' };

beforeEach(() => {
  umami.sites = [];
  umami.funnels = [];
});

await test('analytics:setup makes the site and the report of the four steps, once', async () => {
  const first = await setUpAnalytics({ url, ...settings });
  assert.deepEqual(first, { siteId: SITE, madeSite: true, madeReport: true });
  assert.deepEqual(
    umami.funnels[0]?.parameters?.steps.map(({ value }) => value),
    ['Відкрили товар', 'Додали в кошик', 'Почали оформлення', 'Замовили'],
  );
  const second = await setUpAnalytics({ url, ...settings });
  assert.deepEqual(second, { siteId: SITE, madeSite: false, madeReport: false });
  assert.equal(umami.sites.length + umami.funnels.length, 2);
});

await test('analytics:setup says that the password is wrong, without it', async () => {
  await assert.rejects(setUpAnalytics({ url, ...settings, password: 'guess' }), (error) => {
    assert(error instanceof Error);
    assert.match(error.message, /UMAMI_PASSWORD/);
    assert.doesNotMatch(error.message, /guess/);
    return true;
  });
});
