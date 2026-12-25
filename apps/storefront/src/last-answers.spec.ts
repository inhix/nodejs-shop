import { afterEach, describe, expect, it, vi } from 'vitest';

import { ask, lastAnswer } from './last-answers';

const request = (page: number) => new Request(`http://api.test/${String(page)}`);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ask and lastAnswer', () => {
  it('remembers good answers only, the thousand refreshed last', async () => {
    vi.stubGlobal('fetch', ({ url }: Request) =>
      Promise.resolve(new Response(url, { status: url.endsWith('/404') ? 404 : 200 })),
    );
    for (let page = 1; page <= 1_001; page += 1) await ask(request(page), {});
    expect(lastAnswer(request(404))).toBeUndefined();
    expect(lastAnswer(request(1))?.body).toBe('http://api.test/1');
    await ask(request(1), {});
    await ask(request(1_002), {});
    expect(lastAnswer(request(1))).toBeDefined();
    expect(lastAnswer(request(2))).toBeUndefined();
  });

  it('gives an API that hangs five seconds', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
    const asked: Request[] = [];
    vi.stubGlobal('fetch', (sent: Request) => {
      asked.push(sent);
      return Promise.resolve(new Response('{}'));
    });
    await ask(request(1), {});
    expect(timeout).toHaveBeenCalledWith(5_000);
    expect(asked[0]?.signal.aborted).toBe(true);
  });
});
