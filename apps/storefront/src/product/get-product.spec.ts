import { describe, expect, it, vi } from 'vitest';

import { getProduct, ProductLoadError } from './get-product';

const state = vi.hoisted(() => ({ status: 200, calls: 0 }));
vi.mock('../public-api-client', () => ({
  getPublicApiClient: () => ({
    GET: () => {
      state.calls += 1;
      return Promise.resolve({ error: {}, response: new Response(null, { status: state.status }) });
    },
  }),
}));

describe('getProduct', () => {
  // The page is kept for five minutes: "not found" taken from an outage would stay after it.
  it.each([500, 503, 429])('fails on a %i from the API (TQ2 of #432)', async (status) => {
    state.status = status;
    await expect(getProduct('lon-oliva', 'uk')).rejects.toThrow(ProductLoadError);
  });

  it('is null only when the API says there is no such product', async () => {
    state.status = 404;
    expect(await getProduct('lon-oliva', 'uk')).toBeNull();
  });

  it('never asks the API for an address no product can have', async () => {
    state.calls = 0;
    expect(await getProduct('Не Slug', 'uk')).toBeNull();
    expect(state.calls).toBe(0);
  });
});
