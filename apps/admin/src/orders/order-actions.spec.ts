import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import messages from '../../messages/uk.json';
import { ORDER_PAGE_ACTIONS, refusalOf } from './order-action-state';
import { ORDER, step } from './order-example';
import { runOrderAction } from './order-actions';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/cache', () => ({ refresh }));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined }),
}));

const ID = '01937a5e-0000-7000-8000-000000000001';
const REFUND = '01937a5e-0000-7000-8000-000000000009';
/** What the state says about the refund, for the one action that has one. */
const about = (action: string) => (action === 'record_refund' ? { refundId: REFUND } : {});

/** Records each call; `answer` makes the response. */
function stubApi(answer: () => Response | Promise<Response>) {
  const sent: { call: string; body: unknown }[] = [];
  vi.stubGlobal('fetch', async (request: Request) => {
    const text = await request.text();
    sent.push({
      call: `${request.method} ${new URL(request.url).pathname}`,
      body: text === '' ? null : (JSON.parse(text) as unknown),
    });
    return answer();
  });
  return sent;
}

const refused = (status: number, code: string) => () =>
  Response.json({ type: 'about:blank', title: 'x', status, code, instance: '/x' }, { status });

function run(action: string, text?: string, orderId = ID) {
  const form = new FormData();
  form.set('orderId', orderId);
  form.set('action', action);
  if (text !== undefined) form.set('text', text);
  if (action === 'record_refund') form.set('refundId', REFUND);
  return runOrderAction({}, form);
}

describe('runOrderAction', () => {
  beforeEach(() => {
    vi.stubEnv('API_URL', 'http://api.test');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    refresh.mockClear();
  });

  it.each([
    ['start_fulfilment', undefined, 'fulfilment', null],
    ['cancel', '  Немає в наявності ', 'cancel', { reason: 'Немає в наявності' }],
    ['close_parcel', 'Втрачено', 'shipment/close', { reason: 'Втрачено' }],
    ['return', 'Брак', 'return', { reason: 'Брак' }],
    ['late_return', 'Прихований брак', 'late-return', { reason: 'Прихований брак' }],
    ['refund_by_transfer', undefined, 'refund/bank-transfer', null],
    ['record_refund', 'ПН-1', 'refund/recorded', { refundId: REFUND, reference: 'ПН-1' }],
    ['record_refund', ' ', 'refund/recorded', { refundId: REFUND }],
  ])('%s calls its route and loads the page again', async (action, text, path, body) => {
    const sent = stubApi(() => Response.json({}));

    expect(await run(action, text)).toEqual({ action, ...about(action), result: 'done' });

    expect(sent).toEqual([{ call: `POST /admin/orders/${ID}/${path}`, body }]);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it.each([
    ['cancel', 'ні'],
    ['close_parcel', 'x'],
    ['return', ''],
    ['late_return', ''],
    ['record_refund', 'x'.repeat(101)],
  ])('%s with a wrong text sends nothing and keeps what was typed', async (action, text) => {
    const sent = stubApi(() => Response.json({}));

    expect(await run(action, text)).toEqual({
      action,
      ...about(action),
      invalid: true,
      typed: text,
    });

    expect(sent).toEqual([]);
  });

  it('refuses an unknown action or order without calling the API', async () => {
    const sent = stubApi(() => Response.json({}));

    expect(await run('delete_shipment')).toEqual({ result: 'generic' });
    // A transfer that does not say which refund it is for.
    const form = new FormData();
    form.set('orderId', ID);
    form.set('action', 'record_refund');
    expect(await runOrderAction({}, form)).toEqual({ result: 'generic' });
    expect(await run('cancel', 'Причина', '../users')).toEqual({ result: 'generic' });

    expect(sent).toEqual([]);
  });

  it.each([
    ['cancel', 'cancel_requested', 'cancelled_before'],
    ['return', 'return_received', 'returned_before'],
  ] as const)(
    '%s says so when a colleague was first and their reason stays (#477 V23)',
    async (action, event, before) => {
      const done = (over: Parameters<typeof step>[0]) =>
        stubApi(() =>
          Response.json({
            ...ORDER,
            timeline: [step({}), step({ event, actorType: 'staff', note: 'Немає', ...over })],
          }),
        );

      done({});
      expect(await run(action, ' Немає ')).toEqual({ action, result: 'done' });
      done({ note: 'Брак' });
      expect(await run(action, 'Немає')).toEqual({ action, result: before });
      // The customer cancelled it: nobody of the staff gave a reason.
      done({ actorType: 'customer', note: null });
      expect(await run(action, 'Немає')).toEqual({ action, result: before });
      // The same words, but not from staff, or about something else.
      done({ actorType: 'customer' });
      expect(await run(action, 'Немає')).toEqual({ action, result: before });
      done({ event: 'packed' });
      expect(await run(action, 'Немає')).toEqual({ action, result: before });
    },
  );

  it('says why the API refused, and shows the order as it is now', async () => {
    stubApi(refused(409, 'order_not_cancellable'));

    expect(await run('cancel', 'Немає')).toEqual({
      action: 'cancel',
      result: 'order_not_cancellable',
      typed: 'Немає',
    });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('loads the page again when the answer was lost: the action may have happened', async () => {
    stubApi(() => Promise.reject(new TypeError('fetch failed')));

    expect(await run('start_fulfilment')).toMatchObject({ result: 'unavailable' });
    expect(refresh).toHaveBeenCalledOnce();
  });
});

describe('the words for each result', () => {
  it('has a button and a result for every action', () => {
    for (const action of ORDER_PAGE_ACTIONS) {
      expect(messages.OrderActions[action].button).not.toBe('');
      expect(messages.OrderActions[action].done).not.toBe('');
    }
  });

  it('knows every refusal it has words for, and calls the rest generic', () => {
    for (const code of Object.keys(messages.OrderActions.refusals)) {
      expect(refusalOf(code)).toBe(code);
    }
    expect(refusalOf('something_new')).toBe('generic');
  });
});
