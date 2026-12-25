import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const POST = vi.fn();
vi.mock('../api-client', () => ({ getApiClient: () => Promise.resolve({ POST }) }));

const { askAssistant } = await import('./ask-assistant');

const QUESTION = { page: '/orders', messages: [{ role: 'user', text: 'Як?' }] };

function request(body: unknown, origin = 'http://admin.test'): Request {
  return new Request('http://admin.test/api/assistant', {
    method: 'POST',
    headers: { origin, host: 'admin.test', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('POST /api/assistant (#549)', () => {
  beforeEach(() => {
    POST.mockReset();
  });

  it("passes the API's stream on, never cached or compressed", async () => {
    const line = '{"type":"end","reason":"complete"}\n';
    POST.mockResolvedValue({ data: new Response(line).body, response: new Response() });
    const answer = await askAssistant(request(QUESTION));
    expect(answer.headers.get('cache-control')).toBe('no-store, no-transform');
    expect(await answer.text()).toBe(line);
    expect(POST).toHaveBeenCalledWith(
      '/admin/assistant/questions',
      expect.objectContaining({ body: QUESTION, parseAs: 'stream' }),
    );
  });

  it('refuses another site, and a question that breaks the contract', async () => {
    expect((await askAssistant(request(QUESTION, 'https://evil.test'))).status).toBe(403);
    expect((await askAssistant(request({ page: 'x' }))).status).toBe(400);
    expect(POST).not.toHaveBeenCalled();
  });

  it("answers the API's refusal with its status and code, and an outage with 503", async () => {
    const problem = {
      type: 'about:blank',
      title: 'Too Many Requests',
      status: 429,
      detail: 'Too many requests.',
      instance: '/admin/assistant/questions',
      code: 'rate_limited',
    };
    POST.mockResolvedValueOnce({ error: problem, response: new Response(null, { status: 429 }) });
    const refused = await askAssistant(request(QUESTION));
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ code: 'rate_limited' });
    POST.mockRejectedValueOnce(new TypeError('fetch failed'));
    expect((await askAssistant(request(QUESTION))).status).toBe(503);
  });
});
