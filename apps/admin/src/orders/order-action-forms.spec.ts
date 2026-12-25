import type { AdminOrderAction } from '@shop/contracts';
import { describe, expect, it, vi } from 'vitest';

import messages from '../../messages/uk.json';
import { ORDER_PAGE_ACTIONS } from './order-action-state';
import { payment, receipt, refund, shipment, shown, uah } from './order-example';

vi.mock('./order-actions', () => ({ runOrderAction: () => Promise.resolve({}) }));

const words = messages.OrderActions;
const TRANSFER = refund({
  id: 'own',
  method: 'bank_transfer',
  status: 'pending',
  recordable: true,
});
const MISSING = receipt({ id: 'sale', status: 'failed', fiscalCode: null, recordable: true });
const page = (allowedActions: AdminOrderAction[], over: Parameters<typeof shown>[0] = {}) =>
  shown({ allowedActions, refunds: [TRANSFER], receipts: [MISSING], ...over });

describe('what a bank transfer needs (#433 R9)', () => {
  const text = (value: string) => value.replaceAll("'", '&#x27;').replace('{number}', '1042');
  const { purpose, act } = words.record_refund;
  const transfer = (over: Partial<typeof TRANSFER>, paymentMethod: 'card' | 'cod' = 'cod') =>
    page(['record_refund'], { number: 1042, paymentMethod, refunds: [{ ...TRANSFER, ...over }] });

  it('gives the text for the bank: returned goods, or just the order', () => {
    expect(transfer({ reason: 'order' })).toContain(text(purpose.goods));
    // The card refused the refund; the order may have been cancelled before it was sent.
    const card = transfer({ reason: 'order' }, 'card');
    expect(card).toContain(text(purpose.order));
    expect(card).not.toContain(text(purpose.goods));
    expect(transfer({ reason: 'excess' })).toContain(text(purpose.order));
  });

  it('asks for a return act above 100 UAH, not for money paid twice', () => {
    expect(transfer({ reason: 'order', amount: uah(10_001) })).toContain(text(act));
    expect(transfer({ reason: 'order', amount: uah(10_000) })).not.toContain(text(act));
    expect(transfer({ reason: 'excess', amount: uah(50_000) })).not.toContain(text(act));
  });

  it('says none of it for a refund LiqPay sends itself', () => {
    const own = transfer({ method: 'provider', status: 'processing' });
    expect(own).not.toContain(text(purpose.order));
    expect(own).not.toContain(text(act));
  });
});

describe('why a button is missing (#477 V15, V16)', () => {
  // As the page's HTML writes them.
  const text = (value: string) => value.replaceAll("'", '&#x27;');
  const missing = {
    cancelWaybill: text(words.missing.cancelWaybill),
    cancelPayment: text(words.missing.cancelPayment),
    recordTransfer: text(words.missing.recordTransfer),
  };
  const none = (html: string) => {
    for (const hint of Object.values(missing)) expect(html).not.toContain(hint);
  };

  it('names the waybill or the payment that is in the way of cancelling', () => {
    const live = { status: 'fulfilling' as const, shipment: shipment() };
    expect(page([], live)).toContain(missing.cancelWaybill);
    const paying = { status: 'pending_payment' as const, paymentMethod: 'card' as const };
    const payments = [payment({ status: 'processing' })];
    expect(page([], { ...paying, payments })).toContain(missing.cancelPayment);
  });

  it('says nothing when the button is there, or the order is past cancelling', () => {
    none(page(['cancel'], { status: 'fulfilling', shipment: shipment({ status: 'cancelled' }) }));
    none(page([], { status: 'shipped', shipment: shipment({ status: 'in_transit' }) }));
    none(page([], { status: 'cancelled', payments: [payment({ status: 'processing' })] }));
  });

  it('announces the transfer button until the shop has prepared the refund', () => {
    const returned = {
      status: 'refund_pending' as const,
      paymentMethod: 'cod' as const,
      refunds: [],
    };
    expect(page([], returned)).toContain(missing.recordTransfer);
    const refunds = [refund({ method: 'bank_transfer', status: 'pending' })];
    none(page(['record_refund'], { ...returned, refunds }));
    // A card refund needs nobody.
    none(page([], { ...returned, paymentMethod: 'card' }));
  });
});

describe('the buttons on the order page', () => {
  it('shows exactly the actions the API allows', () => {
    for (const allowed of ORDER_PAGE_ACTIONS) {
      const shownButtons = ORDER_PAGE_ACTIONS.filter((action) =>
        page([allowed]).includes(`value="${action}"`),
      );
      expect(shownButtons).toEqual([allowed]);
    }
  });

  it('shows nothing when nothing is allowed, or only what has no button yet', () => {
    expect(page([])).not.toContain(words.title);
    expect(page(['create_shipment', 'delete_shipment'])).not.toContain(words.title);
  });

  it('says that cancelling gives money back only when the shop has it', () => {
    const { advice } = words.cancel;
    const paid = { payment: { state: 'paid' as const }, status: 'paid' as const };
    expect(page(['cancel'], paid)).toContain(advice.held);
    expect(page(['cancel'])).toContain(advice.none);
    expect(page(['cancel'])).not.toContain(advice.held);
    // Refunded in the provider's cabinet: nothing is sent a second time (#477 V17).
    const refunds = [refund({ reason: 'manual' })];
    const returned = page(['cancel'], { ...paid, payments: [payment()], refunds });
    expect(returned).toContain(advice.returned);
    expect(returned).not.toContain(advice.held);
  });

  it('tells staff to switch to a transfer before paying, and asks for no text', () => {
    const form = page(['refund_by_transfer']);
    expect(form).toContain(words.refund_by_transfer.advice);
    expect(form).not.toContain('name="text"');
    expect(page(['record_refund'])).toContain('name="text"');
  });

  it('has a form for each refund that can be recorded, with its amount (#484 X4)', () => {
    const excess = { ...TRANSFER, id: 'excess', reason: 'excess' as const, amount: uah(7_000) };
    const done = refund({ id: 'done' });
    const form = page(['record_refund'], { refunds: [TRANSFER, excess, done] });

    expect([...form.matchAll(/name="refundId" value="(\w+)"/g)].map((match) => match[1])).toEqual([
      'own',
      'excess',
    ]);
    expect(form).toContain(`${words.record_refund.button}: 70,00 ₴`);
    // Each label belongs to its own field.
    for (const id of ['text-own', 'text-excess']) {
      expect(form.split(`id="${id}"`)).toHaveLength(2);
      expect(form).toContain(`for="${id}"`);
    }
  });

  it('has a form for each receipt that can be recorded, saying which one (#433 R3)', () => {
    const { button, kind, advice } = words.record_receipt;
    const returned = { ...MISSING, id: 'return', kind: 'return' as const };
    const issued = receipt({ id: 'issued' });
    const form = page(['record_receipt'], { receipts: [MISSING, returned, issued] });

    expect([...form.matchAll(/name="receiptId" value="(\w+)"/g)].map((match) => match[1])).toEqual([
      'sale',
      'return',
    ]);
    expect(form).toContain(`${button}: ${kind.sale}, 650,00 ₴`);
    expect(form).toContain(`${button}: ${kind.return}, 650,00 ₴`);
    expect(form).toContain(advice.sale);
    expect(form).toContain(advice.return);
    for (const id of ['text-sale', 'text-return']) {
      expect(form.split(`id="${id}"`)).toHaveLength(2);
      expect(form).toContain(`for="${id}"`);
    }
  });

  it('asks only to confirm a refund LiqPay sends itself (#472 T6)', () => {
    const waiting = refund({ status: 'processing', recordable: true });
    const form = page(['record_refund'], { refunds: [waiting] });
    expect(form).toContain(words.confirm_refund.advice);
    expect(form).not.toContain(words.record_refund.advice);
    expect(form).not.toContain('name="text"');
  });

  it('warns to close only a parcel the customer will not get, and says what follows', () => {
    const { advice } = words.close_parcel;
    expect(page(['close_parcel'], { paymentMethod: 'card' })).toContain(advice.card);
    expect(page(['close_parcel'], { paymentMethod: 'cod' })).toContain(advice.cod);
  });

  it('says who returns the money of a returned order', () => {
    expect(page(['return'], { paymentMethod: 'card' })).toContain(words.return.advice.card);
    expect(page(['return'], { paymentMethod: 'cod' })).toContain(words.return.advice.cod);
    for (const method of ['card', 'cod'] as const) {
      const form = page(['late_return'], { paymentMethod: method });
      expect(form).toContain(words.late_return.advice[method]);
      expect(form).toContain('name="text"');
    }
  });
});
