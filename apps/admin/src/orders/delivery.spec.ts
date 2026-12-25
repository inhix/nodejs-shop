import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import messages from '../../messages/uk.json';
import { GET as cities } from '../app/api/delivery/cities/route';
import { GET as points } from '../app/api/delivery/points/route';
import { changeDelivery } from './delivery-actions';
import { deliveryRefusalOf } from './delivery-state';
import { ORDER, shown } from './order-example';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/cache', () => ({ refresh }));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined }),
}));

const words = messages.Delivery;
const POINT = '01937a5e-0000-7000-8000-0000000000a1';

function stubApi(answer: (url: URL) => Response) {
  const sent: { call: string; body: unknown }[] = [];
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url);
    const text = await request.text();
    sent.push({
      call: `${request.method} ${url.pathname}${url.search}`,
      body: text === '' ? null : (JSON.parse(text) as unknown),
    });
    return answer(url);
  });
  return sent;
}

const refused = (status: number, code: string) => () =>
  Response.json({ type: 'about:blank', title: 'x', status, code, instance: '/x' }, { status });

/** The form as the page sends it, with `typed` over what it was filled with. */
function run(typed: Record<string, string> = {}) {
  const page = shown({ allowedActions: ['change_delivery'] });
  const form = new FormData();
  form.set('orderId', ORDER.id);
  for (const [tag] of page.matchAll(/<input[^>]*>/g)) {
    const name = /name="(\w+)"/.exec(tag)?.[1];
    const value = /value="([^"]*)"/.exec(tag)?.[1] ?? '';
    if (name !== undefined && /^(lastName|firstName|paternalName|phone)(Was)?$/.test(name)) {
      form.set(name, value);
    }
  }
  for (const [name, value] of Object.entries(typed)) form.set(name, value);
  return changeDelivery({}, form);
}

beforeEach(() => {
  vi.stubEnv('API_URL', 'http://api.test');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  refresh.mockClear();
});

describe('changeDelivery (#470 S5)', () => {
  it('sends only what staff changed', async () => {
    const sent = stubApi(() => Response.json({}));

    expect(await run({ phone: '067 111 22 33', pickupPointId: POINT })).toEqual({ result: 'done' });

    expect(sent).toEqual([
      {
        call: `PATCH /admin/orders/${ORDER.id}/delivery`,
        body: { phone: '067 111 22 33', pickupPointId: POINT },
      },
    ]);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('removes an emptied paternal name, and refuses an empty surname itself', async () => {
    const sent = stubApi(() => Response.json({}));
    await run({ paternalNameWas: 'Петрівна', paternalName: '' });
    expect(sent.map(({ body }) => body)).toEqual([{ paternalName: null }]);
    expect(await run({ lastName: '' })).toMatchObject({ result: 'validation_error' });
    expect(sent).toHaveLength(1);
  });

  it('sends nothing when nothing changed', async () => {
    const sent = stubApi(() => Response.json({}));
    expect(await run()).toEqual({ result: 'unchanged' });
    expect(sent).toEqual([]);
  });

  it('says why not, and keeps what was typed', async () => {
    stubApi(refused(409, 'shipment_exists'));
    // Only what staff changed: an untouched field shows what a colleague saved meanwhile (#577).
    expect(await run({ firstName: 'Ольга', pickupPointId: POINT })).toEqual({
      result: 'shipment_exists',
      typed: { firstName: 'Ольга' },
    });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('knows every refusal it has words for, and calls the rest generic', () => {
    const refusals = Object.keys(words.results).filter(
      (key) => key !== 'done' && key !== 'unchanged',
    );
    for (const code of refusals) expect(deliveryRefusalOf(code)).toBe(code);
    expect(deliveryRefusalOf('something_new')).toBe('generic');
  });
});

describe('the delivery section', () => {
  it('has the form only while the delivery can be changed, filled with the recipient', () => {
    expect(shown()).not.toContain(words.button);
    expect(shown()).not.toContain(words.title);
    const page = shown({ allowedActions: ['change_delivery'] });
    expect(page).toContain(words.button);
    expect(page).toMatch(/name="lastName"[^>]*value="Коваль"/);
    expect(page).toMatch(/name="phone"[^>]*value="\+380501234567"/);
  });

  it('asks for a branch only when the order is paid on delivery', () => {
    const allowedActions = ['change_delivery' as const];
    expect(shown({ allowedActions, paymentMethod: 'cod' })).toContain(`>${words.point.titleCod}<`);
    expect(shown({ allowedActions, paymentMethod: 'card' })).toContain(`>${words.point.title}<`);
  });

  it('has the city search of the checkout, not a field of its own', () => {
    const page = shown({ allowedActions: ['change_delivery'] });
    expect(page).toContain('role="combobox"');
    expect(page).toContain(words.point.cityPlaceholder);
    expect(page).toContain('name="pickupPointId"');
  });
});

describe('the picker’s routes', () => {
  const asked = (path: string) => new Request(`http://127.0.0.1:3002/api/delivery/${path}`);

  it('ask the API for cities and for branches only', async () => {
    const sent = stubApi(() => Response.json({ items: [], nextCursor: null }));
    expect((await cities(asked('cities?q=Lviv&limit=10'))).status).toBe(200);
    expect((await points(asked(`points?cityId=${POINT}&cod=true`))).status).toBe(200);
    expect(sent.map(({ call }) => call)).toEqual([
      'GET /store/delivery/cities?q=Lviv&limit=10',
      `GET /store/delivery/points?limit=20&cityId=${POINT}&cod=true`,
    ]);
  });
});
