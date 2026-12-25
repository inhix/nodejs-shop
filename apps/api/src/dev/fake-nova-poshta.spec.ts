import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { WaybillPrintFormat } from '@shop/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NovaPoshtaProvider } from '../shipping/nova-poshta/nova-poshta.provider.js';
import { ShippingProviderError } from '../shipping/shipping-provider.js';
import type { NewWaybill } from '../shipping/shipping-provider.js';
import { outboundStatus, returnStatus } from '../shipping/tracking.js';
import { createFakeNovaPoshta } from './fake-nova-poshta.js';

const SENDER = {
  ref: 'sender',
  contactRef: 'contact',
  cityRef: 'city',
  addressRef: 'branch',
  phone: '+380501234567',
};

// The shop's own client against the fake, over HTTP: the fake must answer as the client expects.
describe('the fake Nova Poshta with our client', () => {
  let server: Server;
  let url: string;
  let provider: NovaPoshtaProvider;
  const onMoved = vi.fn(() => Promise.resolve());

  beforeEach(async () => {
    const handler = createFakeNovaPoshta({ onMoved });
    server = createServer((request, response) => void handler(request, response));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    provider = new NovaPoshtaProvider({ baseUrl: url, apiKey: 'fake', sender: SENDER });
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    onMoved.mockClear();
  });

  async function create(lastName = 'Коваль', over: Partial<NewWaybill> = {}) {
    const person = { lastName, firstName: 'Олена', paternalName: null, phone: '+380671234567' };
    const recipient = await provider.createRecipient(person);
    return provider.createWaybill({
      recipient,
      recipientPhone: person.phone,
      cityRef: 'kyiv',
      pointRef: 'branch-1',
      toLocker: false,
      description: 'Замовлення №100001',
      declaredValue: 65_000,
      codAmount: null,
      weightGrams: 500,
      lengthCm: 30,
      widthCm: 20,
      heightCm: 10,
      sendDate: new Date(),
      ...over,
    });
  }

  const post = (path: string, form: Record<string, string>) =>
    fetch(url + path, { method: 'POST', body: new URLSearchParams(form), redirect: 'manual' });
  const move = async (number: string, to: string) => (await post('/move', { number, to })).status;
  const tracked = async (number: string) => (await provider.track([number]))[0];

  const failure = async (run: Promise<unknown>) => {
    const error: unknown = await run.then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    if (!(error instanceof ShippingProviderError)) throw new Error('Expected a refusal');
    return error;
  };

  it('creates a waybill with a new number, a cost and a date, and shows it on the page', async () => {
    const [first, second] = [await create(), await create()];

    expect(first.number).toMatch(/^\d{14}$/);
    expect(second.number).not.toBe(first.number);
    expect(first.deliveryCost).toBe(9_000);
    expect(first.estimatedDeliveryDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(await (await fetch(url)).text()).toContain(first.number);
  });

  it('moves a parcel to the customer, one step at a time', async () => {
    const { number } = await create();
    const seen: string[] = [];
    for (const to of ['in_transit', 'arrived', 'collected']) {
      expect(await move(number, to)).toBe(303);
      seen.push(outboundStatus((await tracked(number))?.statusCode ?? ''));
    }

    expect(seen).toEqual(['in_transit', 'arrived', 'delivered']);
    expect(onMoved).toHaveBeenCalledTimes(3);
    expect(await move(number, 'refused')).toBe(400);
  });

  it('sends a refused parcel back on its own waybill', async () => {
    const { number } = await create();
    for (const to of ['in_transit', 'arrived', 'refused']) await move(number, to);

    const refused = await tracked(number);
    expect(outboundStatus(refused?.statusCode ?? '')).toBe('returning');
    const back = refused?.basisNumber ?? '';
    expect(returnStatus((await tracked(back))?.statusCode ?? '')).toBe('returning');
    await move(back, 'arrived');
    await move(back, 'collected');
    expect(returnStatus((await tracked(back))?.statusCode ?? '')).toBe('returned');
  });

  it('can lose a parcel, or its waybill, also on the way back', async () => {
    for (const [to, code] of [
      ['lost', '124'],
      ['deleted', '2'],
    ] as const) {
      const { number } = await create();
      for (const step of ['in_transit', 'arrived', 'refused']) await move(number, step);
      const back = (await tracked(number))?.basisNumber ?? '';
      expect(await move(back, to)).toBe(303);
      expect((await tracked(back))?.statusCode).toBe(code);
      expect(await move(back, 'arrived')).toBe(400);
    }
  });

  it('deletes a waybill only until the parcel is handed over', async () => {
    const deleted = await create();
    await provider.deleteWaybill(deleted.ref);
    expect((await tracked(deleted.number))?.statusCode).toBe('2');
    // Again: "already deleted", which our client treats as done.
    await provider.deleteWaybill(deleted.ref);

    const sent = await create();
    await move(sent.number, 'in_transit');
    expect(await failure(provider.deleteWaybill(sent.ref))).toMatchObject({
      codes: ['30001302604'],
      retryable: false,
    });
  });

  it.each([
    ['refuse', { codes: ['20000300434'], retryable: false, outcomeUnknown: false }],
    ['lose_answer', { retryable: true, outcomeUnknown: true }],
    ['unavailable', { retryable: true, outcomeUnknown: false }],
  ])('can %s the next waybill, and only that one', async (to, expected) => {
    expect((await post('/next', { to })).status).toBe(303);

    expect(await failure(create())).toMatchObject(expected);
    expect((await create()).number).toMatch(/^\d{14}$/);
  });

  it('refuses what Nova Poshta refuses: a Latin name, payment control at a locker', async () => {
    expect((await failure(create('Koval'))).codes).toEqual(['20000201110']);
    const atLocker = { toLocker: true, codAmount: 65_000 };
    expect((await failure(create('Коваль', atLocker))).codes).toEqual(['20000200032']);
  });

  it('refuses the directory, so a sync fails instead of closing every pickup point', async () => {
    await failure(provider.listCities(1));
    await failure(provider.listPoints(1));
  });

  it('says a number it does not know is not found', async () => {
    expect(await tracked('20450000000000')).toMatchObject({ statusCode: '3' });
  });

  it('prints labels six to a sheet, one to a page on a label printer, and whole waybills', async () => {
    const numbers: string[] = [];
    for (let index = 0; index < 7; index += 1) numbers.push((await create()).number);
    const pages = async (format: WaybillPrintFormat) =>
      /\/Count (\d+)/.exec((await provider.printWaybills(numbers, format)).toString('latin1'))?.[1];
    expect(await pages('labels_a4')).toBe('2');
    expect(await pages('labels_100x100')).toBe('7');
    expect(await pages('waybills')).toBe('7');
    const file = (await provider.printWaybills(numbers, 'labels_a4')).toString('latin1');
    for (const number of numbers) expect(file).toContain(number);
  });

  it('prints nothing for a deleted waybill', async () => {
    const { ref, number } = await create();
    await provider.deleteWaybill(ref);
    expect((await failure(provider.printWaybills([number], 'labels_a4'))).message).toContain(
      'sent no PDF',
    );
  });
});
