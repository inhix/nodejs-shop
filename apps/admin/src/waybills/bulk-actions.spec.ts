import { MAX_BULK_SHIPMENTS } from '@shop/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { shipment } from '../orders/order-example';
import { createWaybills } from './bulk-actions';
import { PAGE_SIZE } from './waybills-view';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/cache', () => ({ refresh }));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined }),
}));

const A = '01937a5e-0000-7000-8000-00000000000a';
const B = '01937a5e-0000-7000-8000-00000000000b';
const COMMON = { 'common.lengthCm': '30', 'common.widthCm': '20', 'common.heightCm': '10' };

function stubApi(answer: () => Response | Promise<Response>) {
  const sent: { call: string; body: unknown }[] = [];
  vi.stubGlobal('fetch', async (request: Request) => {
    const body = JSON.parse(await request.text()) as unknown;
    sent.push({ call: `${request.method} ${new URL(request.url).pathname}`, body });
    return answer();
  });
  return sent;
}

const queued = (orderId: string, parcel: Parameters<typeof shipment>[0] = {}) => ({
  orderId,
  shipment: shipment({ status: 'queued', waybillNumber: null, ...parcel }),
  error: null,
});

/** The form with orders A (№1) and B (№2), as the page sends it. */
function run(fields: Record<string, string>) {
  const form = new FormData();
  for (const [index, id] of [A, B].entries()) {
    form.append('order', id);
    form.set(`number.${id}`, String(index + 1));
  }
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return createWaybills({}, form);
}

describe('createWaybills', () => {
  beforeEach(() => {
    vi.stubEnv('API_URL', 'http://api.test');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    refresh.mockClear();
  });

  it('sends the orders with a weight, with the common sizes or their own', async () => {
    const sent = stubApi(() =>
      Response.json({
        results: [queued(A, { weightKg: 0.8 }), queued(B, { weightKg: 2, lengthCm: 60 })],
      }),
    );

    const state = await run({
      ...COMMON,
      [`weightKg.${A}`]: '0,8',
      [`weightKg.${B}`]: '2',
      [`lengthCm.${B}`]: '60',
    });

    expect(state).toMatchObject({ queued: ['1', '2'], refused: [] });
    expect(sent).toEqual([
      {
        call: 'POST /admin/shipments/bulk',
        body: {
          shipments: [
            { orderId: A, weightKg: 0.8, lengthCm: 30, widthCm: 20, heightCm: 10 },
            { orderId: B, weightKg: 2, lengthCm: 60, widthCm: 20, heightCm: 10 },
          ],
        },
      },
    ]);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('leaves out an order without a weight', async () => {
    const sent = stubApi(() => Response.json({ results: [queued(B)] }));

    expect(await run({ ...COMMON, [`weightKg.${B}`]: '1' })).toMatchObject({ queued: ['2'] });

    expect(sent[0]?.body).toMatchObject({ shipments: [{ orderId: B }] });
  });

  it('tells an order that already had another waybill from the new ones (#477 V14)', async () => {
    stubApi(() => Response.json({ results: [queued(A), queued(B, { weightKg: 5 })] }));

    const state = await run({ ...COMMON, [`weightKg.${A}`]: '1', [`weightKg.${B}`]: '1' });

    expect(state).toMatchObject({
      queued: ['1'],
      refused: [{ number: '2', reason: 'parcel_ignored' }],
    });
  });

  it('sends nothing while a weight looks like grams (#477 V20)', async () => {
    const sent = stubApi(() => Response.json({}));

    const state = await run({ ...COMMON, [`weightKg.${A}`]: '30', [`weightKg.${B}`]: '800' });

    const heavy = [`weightKg.${B}`];
    expect(state).toMatchObject({ problem: 'invalid', invalid: heavy, heavy });
    expect(sent).toEqual([]);
  });

  it('says why an order was refused, next to those that were not', async () => {
    const error = { code: 'parcel_too_large_for_locker', detail: 'x' };
    stubApi(() => Response.json({ results: [queued(A), { orderId: B, shipment: null, error }] }));

    const state = await run({ ...COMMON, [`weightKg.${A}`]: '1', [`weightKg.${B}`]: '25' });

    expect(state).toMatchObject({
      queued: ['1'],
      refused: [{ number: '2', reason: 'parcel_too_large_for_locker' }],
    });
  });

  it.each([
    ['a weight', { ...COMMON, [`weightKg.${A}`]: '1', [`weightKg.${B}`]: 'x' }, [`weightKg.${B}`]],
    ['a missing common size', { [`weightKg.${A}`]: '1' }, Object.keys(COMMON)],
    ['own sizes without a weight', { ...COMMON, [`widthCm.${A}`]: '5' }, [`weightKg.${A}`]],
    [
      'an own size',
      { ...COMMON, [`weightKg.${A}`]: '1', [`widthCm.${A}`]: '999' },
      [`widthCm.${A}`],
    ],
  ])('sends nothing when %s makes no sense, and names the field', async (_case, fields, names) => {
    const sent = stubApi(() => Response.json({}));

    const state = await run(fields);

    expect(state).toMatchObject({ problem: 'invalid', invalid: names, typed: fields });
    expect(sent).toEqual([]);
  });

  it('asks for a weight when none was filled in', async () => {
    const sent = stubApi(() => Response.json({}));

    expect(await run(COMMON)).toMatchObject({ problem: 'empty' });
    expect(sent).toEqual([]);
  });

  it('keeps what was typed when the shop did not answer', async () => {
    stubApi(() => Promise.reject(new TypeError('fetch failed')));

    const fields = { ...COMMON, [`weightKg.${A}`]: '1' };
    expect(await run(fields)).toMatchObject({ problem: 'unavailable', typed: fields });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("reads only the form's own fields, whatever else is sent", async () => {
    stubApi(() => Response.json({}));

    const { typed } = await run({ ...COMMON, 'x.__proto__': '1', 'weightKg.other': '1' });

    const own = [...Object.keys(COMMON), `number.${A}`, `number.${B}`];
    expect(Object.keys(typed ?? {}).toSorted()).toEqual(own.toSorted());
  });

  it('can take a whole page of orders', () => {
    expect(PAGE_SIZE).toBeLessThanOrEqual(MAX_BULK_SHIPMENTS);
  });
});
