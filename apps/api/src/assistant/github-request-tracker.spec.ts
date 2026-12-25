import { http, HttpResponse } from 'msw/http';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { GithubRequestTracker } from './github-request-tracker.js';

const ISSUES = 'https://github.test/repos/shop/requests/issues';
const server = setupServer();
beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});
afterEach(() => {
  server.resetHandlers();
});
afterAll(() => {
  server.close();
});

const tracker = new GithubRequestTracker({
  baseUrl: 'https://github.test',
  repository: 'shop/requests',
  token: 'secret-token',
});
const create = () => tracker.create({ kind: 'problem', title: 'Не друкує', body: 'Текст' });

describe('GithubRequestTracker (docs/vendor/github/issues-api.md)', () => {
  it('creates a labelled issue', async () => {
    let sent: { headers: Headers; body: unknown } | undefined;
    server.use(
      http.post(ISSUES, async ({ request }) => {
        sent = { headers: request.headers, body: await request.json() };
        const url = 'https://github.com/shop/requests/issues/7';
        return HttpResponse.json({ number: 7, html_url: url, state: 'open' }, { status: 201 });
      }),
    );
    expect(await create()).toEqual({ number: 7, url: 'https://github.com/shop/requests/issues/7' });
    expect(sent?.body).toEqual({ title: 'Не друкує', body: 'Текст', labels: ['staff-problem'] });
    expect(sent?.headers.get('authorization')).toBe('Bearer secret-token');
    expect(sent?.headers.get('x-github-api-version')).toBe('2026-03-10');
  });

  it.each([301, 401, 403, 404, 410, 422, 429])('was not created after HTTP %i', async (status) => {
    server.use(http.post(ISSUES, () => HttpResponse.json({ message: 'No' }, { status })));
    await expect(create()).rejects.toMatchObject({ reason: 'refused', status });
  });

  it.each([
    ['a failure of GitHub', () => new HttpResponse('Oops', { status: 503 })],
    ['no answer', () => HttpResponse.error()],
    ['an answer we cannot read', () => new HttpResponse('Created', { status: 201 })],
  ])('may have been created after %s', async (_name, answer) => {
    server.use(http.post(ISSUES, answer));
    await expect(create()).rejects.toMatchObject({ reason: 'no_answer' });
  });
});
