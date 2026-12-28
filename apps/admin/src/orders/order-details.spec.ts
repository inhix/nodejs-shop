import { ORDER_ACTORS, ORDER_PAYMENT_STATES } from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import messages from '../../messages/uk.json';
import { ITEM, shown, step, uah } from './order-example';

describe('OrderDetails', () => {
  it('shows the order, the customer and the pickup point', () => {
    const page = shown();
    for (const text of [
      'Замовлення №1042',
      'Прийнято',
      '24.12.2026, 00:30',
      'При отриманні',
      'Коваль Олена',
      'tel:+380501234567',
      'mailto:olena@example.com',
      'Без облікового запису',
      'Відділення №1: вул. Тестова, 1',
      'Тестоград, Київська область',
    ]) {
      expect(page).toContain(text);
    }
  });

  it('writes fabric in metres at its price per metre, never in 10 cm steps', () => {
    const page = shown();
    expect(page).toContain('1,3 м');
    expect(page).toContain('500,00 ₴/м');
    expect(page).toContain('LEN-1 · синій');
    expect(page).not.toContain('× 13');
    expect(page).not.toContain('>50,00 ₴');
  });

  it('counts pieces, and tells a sample from the fabric itself', () => {
    const sample = {
      ...ITEM,
      kind: 'sample' as const,
      measure: 'piece' as const,
      quantity: 1,
      unitPrice: uah(2_500),
      pricePerMetre: null,
      lineTotal: uah(2_500),
    };
    const page = shown({ items: [ITEM, sample] });
    expect(page).toContain('Зразок: Льон');
    expect(page).toContain('× 1');
    expect(page).toContain('25,00 ₴');
  });

  it('shows what the customer asked for above the products and the buttons (#705)', () => {
    const page = shown({
      customerNote: 'Одним <b>шматком</b>',
      allowedActions: ['start_fulfilment'],
    });
    const note = page.indexOf('Одним &lt;b&gt;шматком&lt;/b&gt;');
    expect(note).toBeGreaterThan(-1);
    expect(note).toBeLessThan(page.indexOf('Почати збирання'));
    expect(note).toBeLessThan(page.indexOf('id="order-items"'));
    expect(shown()).not.toContain(messages.Order.customerNote);
  });

  it('shows how a discount changed the total, and nothing about one otherwise', () => {
    expect(shown()).not.toContain('Знижка');
    const page = shown({ discount: uah(6_500), discountCode: 'ZYMA10', total: uah(58_500) });
    expect(page).toContain('Знижка за кодом ZYMA10');
    expect(page).toContain('−65,00 ₴');
    expect(page).toContain('585,00 ₴');
  });

  it('says how the payment stands in words, for every state', () => {
    const words: Record<string, string> = messages.Order.paymentState;
    for (const state of ORDER_PAYMENT_STATES.filter((value) => value !== 'cash_on_delivery')) {
      expect(shown({ paymentMethod: 'card', payment: { state } })).toContain(
        `Картка · ${words[state] ?? 'missing'}`,
      );
    }
  });

  it('says when an unpaid order will be cancelled', () => {
    const page = shown({ status: 'pending_payment', paymentDueAt: '2026-12-23T23:00:00.000Z' });
    expect(page).toContain('Без оплати замовлення скасується 24.12.2026, 01:00.');
  });

  it('leads back to the list it was opened from (#477 V22)', () => {
    const list = '/orders?view=all&amp;status=paid';
    expect(shown({}, '/orders?view=all&status=paid')).toContain(`href="${list}"`);
  });

  it('says when an old order has no pickup point', () => {
    expect(shown({ delivery: null })).toContain('Відділення не вказано.');
  });

  it('names who did each step, with their reason', () => {
    const page = shown({
      timeline: [
        step({}),
        step({
          status: 'cancelled',
          event: 'cancel_requested',
          actorType: 'staff',
          actorName: 'Тестова Марія',
          note: 'Немає в наявності',
        }),
      ],
    });
    expect(page).toContain('Тестова Марія');
    expect(page).toContain('Причина: Немає в наявності');
  });

  it('has a word for every kind of actor without a name', () => {
    for (const actorType of ORDER_ACTORS) {
      expect(shown({ timeline: [step({ actorType })] })).toContain(
        messages.Order.actors[actorType],
      );
    }
  });

  it('explains a cancel nobody asked for, and shows no code for a step it does not know', () => {
    const expired = step({
      status: 'cancelled',
      event: 'reservation_expired',
      actorType: 'system',
    });
    expect(shown({ timeline: [expired] })).toContain('Автоматично · не оплачено вчасно');
    expect(shown({ timeline: [step({ event: 'toString' })] })).not.toContain('toString');
  });
});
