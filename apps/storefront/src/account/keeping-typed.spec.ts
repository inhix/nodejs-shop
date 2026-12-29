import { afterEach, describe, expect, it, vi } from 'vitest';

import { keepingTyped } from './keeping-typed';

const lost = () => Promise.reject(new TypeError('Failed to fetch'));

describe('keepingTyped', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('gives back what was typed when the answer is lost', async () => {
    vi.stubGlobal('window', {});
    const form = new FormData();
    form.set('message', 'Чи є синій льон?');
    form.set('website', '');
    expect(await keepingTyped(lost, ['name', 'message'])({ at: 0 }, form)).toEqual({
      at: expect.any(Number) as number,
      formError: 'connection_lost',
      values: { name: '', message: 'Чи є синій льон?' },
    });
  });

  it('leaves the action itself in the HTML, for a browser without scripts', () => {
    expect(keepingTyped(lost, ['name'])).toBe(lost);
  });
});
