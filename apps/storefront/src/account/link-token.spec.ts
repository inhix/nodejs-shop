import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  keepVerificationToken,
  takeKeptVerificationToken,
  takeTokenFromLocation,
  tokenFromHash,
} from './link-token';

const TOKEN = 'abcDEF0123456789_-xyzabcDEF0123456789_-xyz1';

describe('tokenFromHash', () => {
  it('reads the token after #token=', () => {
    expect(tokenFromHash(`#token=${TOKEN}`)).toBe(TOKEN);
    expect(tokenFromHash(`token=${encodeURIComponent(TOKEN)}`)).toBe(TOKEN);
  });

  it('takes a longer token where the page says so: a sealed address (#751)', () => {
    const token = `v2.${'a'.repeat(400)}`;
    expect(tokenFromHash(`#token=${token}`)).toBeNull();
    expect(tokenFromHash(`#token=${token}`, 1_000)).toBe(token);
  });

  it.each([
    ['no fragment', ''],
    ['another key', `#code=${TOKEN}`],
    ['an empty token', '#token='],
    ['a token too short', '#token=short'],
    ['a token too long', `#token=${'a'.repeat(129)}`],
  ])('answers null for %s', (_case, hash) => {
    expect(tokenFromHash(hash)).toBeNull();
  });
});

describe('takeTokenFromLocation', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('removes the fragment from the address, keeping the path and query', () => {
    const replaceState = vi.fn();
    vi.stubGlobal('window', {
      location: { hash: `#token=${TOKEN}`, pathname: '/en/reset-password', search: '?x=1' },
      history: { state: { key: 1 }, replaceState },
    });

    expect(takeTokenFromLocation()).toBe(TOKEN);
    expect(replaceState).toHaveBeenCalledWith({ key: 1 }, '', '/en/reset-password?x=1');
  });

  it('leaves an address without a fragment alone', () => {
    const replaceState = vi.fn();
    vi.stubGlobal('window', {
      location: { hash: '', pathname: '/verify-email', search: '' },
      history: { state: null, replaceState },
    });

    expect(takeTokenFromLocation()).toBeNull();
    expect(replaceState).not.toHaveBeenCalled();
  });
});

describe('the verification token kept while signing in (#476 U1)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('is handed back once', () => {
    const kept = new Map<string, string>();
    vi.stubGlobal('window', {
      sessionStorage: {
        getItem: (key: string) => kept.get(key) ?? null,
        setItem: (key: string, value: string) => kept.set(key, value),
        removeItem: (key: string) => kept.delete(key),
      },
    });

    keepVerificationToken(TOKEN);

    expect(takeKeptVerificationToken()).toBe(TOKEN);
    expect(takeKeptVerificationToken()).toBeNull();
  });

  it('is simply not there when the browser refuses storage', () => {
    vi.stubGlobal('window', {
      get sessionStorage(): Storage {
        throw new DOMException('denied', 'SecurityError');
      },
    });

    keepVerificationToken(TOKEN);

    expect(takeKeptVerificationToken()).toBeNull();
  });
});
