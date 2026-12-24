import type { CurrentUser } from '@shop/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { requireStaff } from './current-staff';

vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`redirect to ${url}`);
  },
}));

function stubMe(over: Partial<CurrentUser>): void {
  const user: CurrentUser = {
    id: '01937a5e-0000-7000-8000-000000000001',
    email: 'john.doe@example.com',
    firstName: 'John',
    lastName: 'Doe',
    role: 'staff',
    locale: 'uk',
    emailVerified: true,
    paternalName: null,
    phone: null,
    secondFactor: 'verified',
    session: { expiresAt: '2026-12-25T00:00:00.000Z', absoluteExpiresAt: null },
    ...over,
  };
  vi.stubGlobal('fetch', () => Promise.resolve(Response.json(user)));
}

describe('requireStaff', () => {
  beforeEach(() => {
    vi.stubEnv('API_URL', 'http://api.test');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('lets staff in who passed their second factor', async () => {
    stubMe({});
    expect((await requireStaff())?.role).toBe('staff');
  });

  it('asks for the code before any staff page', async () => {
    stubMe({ secondFactor: 'required' });
    await expect(requireStaff()).rejects.toThrow(/^redirect to \/second-factor$/);
  });

  it('has a second factor set up before any staff page', async () => {
    stubMe({ secondFactor: 'setup_required' });
    await expect(requireStaff()).rejects.toThrow(/^redirect to \/second-factor\/set-up$/);
  });

  it('sends a customer to "no access"', async () => {
    stubMe({ role: 'customer' });
    await expect(requireStaff()).rejects.toThrow('redirect to /no-access');
  });
});
