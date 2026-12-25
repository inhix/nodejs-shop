import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import messages from '../../messages/uk.json';
import { KNOWN_CARRIER_ERRORS } from './carrier-error';
import { hiddenFields, ORDER, shipment, shown } from './order-example';
import { changeWaybill } from './waybill-actions';
import { waybillRefusalOf } from './waybill-state';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/cache', () => ({ refresh }));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined }),
}));

const words = messages.Waybill;
const PATH = `/admin/orders/${ORDER.id}/shipment`;
const DELETE = { action: 'delete', shipmentId: shipment().id };
const PARCEL = { weightKg: '0,8', lengthCm: '30', widthCm: '20', heightCm: '10' };
/** What the API answers for that parcel. */
const MADE = shipment({ weightKg: 0.8 });

function stubApi(answer: () => Response | Promise<Response>) {
  const sent: { call: string; body: unknown }[] = [];
  vi.stubGlobal('fetch', async (request: Request) => {
    const text = await request.text();
    sent.push({
      call: `${request.method} ${request.url.replace('http://api.test', '')}`,
      body: text === '' ? null : (JSON.parse(text) as unknown),
    });
    return answer();
  });
  return sent;
}

const refused = (status: number, code: string) => () =>
  Response.json({ type: 'about:blank', title: 'x', status, code, instance: '/x' }, { status });

function run(fields: Record<string, string>) {
  const form = new FormData();
  form.set('orderId', ORDER.id);
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return changeWaybill({}, form);
}

describe('changeWaybill', () => {
  beforeEach(() => {
    vi.stubEnv('API_URL', 'http://api.test');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    refresh.mockClear();
  });

  it('sends the parcel as numbers, a decimal comma included', async () => {
    const sent = stubApi(() => Response.json(MADE, { status: 201 }));

    expect(await run({ action: 'create', ...PARCEL })).toEqual({ done: 'created' });

    const body = { weightKg: 0.8, lengthCm: 30, widthCm: 20, heightCm: 10 };
    expect(sent).toEqual([{ call: `POST ${PATH}`, body }]);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it.each([
    ['queued', 'queued'],
    ['creating', 'queued'],
    ['needs_check', 'needs_check'],
  ] as const)('does not call a %s waybill created', async (status, done) => {
    const answer = { ...MADE, status, waybillNumber: null };
    stubApi(() => Response.json(answer, { status: 201 }));

    expect(await run({ action: 'create', ...PARCEL })).toEqual({ done });
  });

  it.each(['weightKg', 'lengthCm', 'widthCm', 'heightCm'] as const)(
    'says that a waybill was there already when its %s is another (#477 V14)',
    async (name) => {
      stubApi(() => Response.json({ ...MADE, [name]: 7 }));

      expect(await run({ action: 'create', ...PARCEL })).toEqual({
        refusal: 'parcel_ignored',
        typed: PARCEL,
      });
    },
  );

  it('asks about a weight that looks like grams, once for each weight (#477 V20)', async () => {
    const sent = stubApi(() => Response.json({ ...MADE, weightKg: 800 }, { status: 201 }));
    const typed = { ...PARCEL, weightKg: '800' };

    expect(await run({ action: 'create', ...typed })).toEqual({ heavy: true, typed });
    // Confirmed for 40 kg, then changed.
    expect(await run({ action: 'create', ...typed, heavy: '40' })).toEqual({ heavy: true, typed });
    expect(sent).toEqual([]);

    expect(await run({ action: 'create', ...typed, heavy: '800' })).toEqual({ done: 'created' });
    expect(sent).toHaveLength(1);
  });

  it('does not ask about a weight up to 30 kg', async () => {
    stubApi(() => Response.json({ ...MADE, weightKg: 30 }, { status: 201 }));
    expect(await run({ action: 'create', ...PARCEL, weightKg: '30' })).toEqual({ done: 'created' });
  });

  it('names each field that makes no sense, and sends nothing', async () => {
    const sent = stubApi(() => Response.json({}));
    const typed = { weightKg: '0', lengthCm: '', widthCm: '20,5', heightCm: '10' };

    expect(await run({ action: 'create', ...typed })).toEqual({
      invalid: ['weightKg', 'lengthCm', 'widthCm'],
      typed,
    });
    expect(sent).toEqual([]);
  });

  it('keeps the parcel after a refusal and loads the page again for the reason', async () => {
    stubApi(refused(400, 'carrier_refused'));

    const state = await run({ action: 'create', ...PARCEL });

    expect(state).toEqual({ refusal: 'carrier_refused', typed: PARCEL });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it.each(['created', 'needs_check'] as const)(
    'deletes the %s waybill the page shows, and no other',
    async (status) => {
      const sent = stubApi(() => Response.json(shipment({ status: 'cancelled' })));
      const page = shown({
        allowedActions: ['delete_shipment'],
        shipment: shipment({ status, waybillNumber: null }),
      });
      expect(await run(hiddenFields(page))).toEqual({ done: 'deleted' });

      expect(sent).toEqual([{ call: `DELETE ${PATH}?shipmentId=${shipment().id}`, body: null }]);
    },
  );

  it.each(['waybill_not_deletable', 'shipment_changed'])('says why not: %s', async (code) => {
    stubApi(refused(409, code));
    expect(await run(DELETE)).toEqual({ refusal: code });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('loads the page again when the answer was lost', async () => {
    stubApi(() => Promise.reject(new TypeError('fetch failed')));

    expect(await run(DELETE)).toEqual({ refusal: 'unavailable' });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('refuses an unknown action, order or waybill without calling the API', async () => {
    const sent = stubApi(() => Response.json({}));

    expect(await run({ action: 'print' })).toEqual({ refusal: 'generic' });
    expect(await run({ ...DELETE, orderId: '../users' })).toEqual({ refusal: 'generic' });
    expect(await run({ action: 'delete' })).toEqual({ refusal: 'generic' });
    expect(sent).toEqual([]);
  });

  it('knows every refusal it has words for, and calls the rest generic', () => {
    for (const code of Object.keys(words.refusals)) expect(waybillRefusalOf(code)).toBe(code);
    expect(waybillRefusalOf('something_new')).toBe('generic');
  });
});

describe('the waybill section', () => {
  it('has the form only when a waybill can be created, empty the first time', () => {
    expect(shown()).not.toContain(words.create.button);
    const page = shown({ allowedActions: ['create_shipment'] });
    expect(page).toContain(words.create.button);
    expect(page).not.toMatch(/name="weightKg"[^>]*value=/);
  });

  it('starts with the previous parcel after a refusal or a deletion', () => {
    for (const status of ['failed', 'cancelled'] as const) {
      const page = shown({
        allowedActions: ['create_shipment'],
        shipment: shipment({ status, weightKg: 0.8 }),
      });
      expect(page).toMatch(/name="weightKg"[^>]*value="0,8"/);
      expect(page).toMatch(/name="lengthCm"[^>]*value="30"/);
    }
  });

  it('names the limits only for a locker', () => {
    const allowedActions = ['create_shipment' as const];
    const { delivery } = ORDER;
    if (delivery === null) throw new Error('The example order has a pickup point');
    expect(shown({ allowedActions })).not.toContain(words.create.locker);
    expect(shown({ allowedActions, delivery: { ...delivery, kind: 'locker' } })).toContain(
      words.create.locker,
    );
  });

  it('deletes a waybill, but asks to look in the cabinet for one nobody can confirm', () => {
    const allowedActions = ['delete_shipment' as const];
    expect(shown({ allowedActions, shipment: shipment() })).toContain(words.delete.button);
    const unsure = shown({ allowedActions, shipment: shipment({ status: 'needs_check' }) });
    expect(unsure).toContain(words.checked.advice);
    expect(unsure).not.toContain(words.delete.button);
  });

  it('does not ask for a lost parcel to be with us (#477 V13)', () => {
    const page = shown({
      status: 'fulfilling',
      allowedActions: ['delete_shipment'],
      shipment: shipment({ status: 'lost' }),
    });
    expect(page).toContain(words.lost.advice);
    expect(page).not.toContain(words.delete.advice);
  });

  it('says why a packed order has no button for a waybill (#477 V15)', () => {
    const { order_without_pickup_point: noPoint, shipping_not_configured: notSetUp } =
      words.refusals;
    const packed = { status: 'fulfilling' as const };
    expect(shown(packed)).toContain(notSetUp);
    expect(shown({ ...packed, delivery: null })).toContain(noPoint);
    for (const fine of [
      shown({ ...packed, allowedActions: ['create_shipment'] }),
      shown({ ...packed, shipment: shipment() }),
      shown(),
    ]) {
      expect(fine).not.toContain(notSetUp);
      expect(fine).not.toContain(noPoint);
    }
    // A refused waybill is no waybill: another one is needed.
    expect(shown({ ...packed, shipment: shipment({ status: 'failed' }) })).toContain(notSetUp);
  });

  it('says a refusal in words where it can, else by its code', () => {
    const codes = messages.OrderWaybill.errors;
    expect(Object.keys(codes).sort()).toEqual([...KNOWN_CARRIER_ERRORS].sort());
    const page = shown({
      shipment: shipment({ status: 'failed', errorCodes: ['20000300434', '20009999999'] }),
    });
    expect(page).toContain(codes['20000300434']);
    expect(page).toContain('Код помилки Нової пошти: 20009999999');
    expect(page).not.toContain(messages.OrderWaybill.noReason);
  });

  it('explains a waybill that failed without a reason from Nova Poshta (#470)', () => {
    const { noReason } = messages.OrderWaybill;
    expect(shown({ shipment: shipment({ status: 'failed' }) })).toContain(noReason);
    expect(shown({ shipment: shipment() })).not.toContain(noReason);
  });
});
