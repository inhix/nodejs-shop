import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import messages from '../../messages/uk.json';
import SecurityPage from '../app/(staff)/security/page';

vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined }),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
vi.mock('next-intl/server', () => ({
  getTranslations: () => Promise.resolve((key: string) => key),
}));
vi.mock('../staff/current-staff', () => ({ requireStaff: () => Promise.resolve({}) }));
vi.mock('./actions', () => ({}));

const words = messages.SecondFactor.overview;

beforeEach(() => {
  vi.stubEnv('API_URL', 'http://api.test');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function page(answer: Response): Promise<string> {
  vi.stubGlobal('fetch', (request: Request) => {
    expect(new URL(request.url).pathname).toBe('/me/second-factor');
    return Promise.resolve(answer);
  });
  const children = await SecurityPage();
  return renderToStaticMarkup(
    createElement(NextIntlClientProvider, { locale: 'uk', messages, children }),
  );
}

it('shows how many recovery codes the API counts, and says when it could not', async () => {
  expect(await page(Response.json({ recoveryCodesLeft: 3 }))).toContain('Залишилося 3 ');
  expect(await page(Response.json({ recoveryCodesLeft: 0 }))).toContain(words.noCodesLeft);
  expect(await page(new Response('', { status: 502 }))).toContain(words.codesUnknown);
});
