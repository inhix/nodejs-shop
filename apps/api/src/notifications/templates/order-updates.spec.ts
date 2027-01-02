import type { Order } from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import { TEST_FRAME } from '../../../test/support/email-frame.js';
import type { OrderEmailContext } from '../order-emails.service.js';
import { formatMoney } from './format.js';
import {
  renderExcessPayment,
  renderOrderCancelled,
  renderOrderPaid,
  renderOrderRefunded,
  renderOrderShipped,
  renderOrderSwitchedToCod,
  renderReturnReceived,
} from './order-updates.js';
import { renderStaffAlert } from './staff-alert.js';

const order: Order = {
  id: '01a27d00-0000-7000-8000-000000000001',
  number: 100123,
  status: 'paid',
  paymentMethod: 'card',
  placedAt: '2026-12-16T10:00:00.000Z',
  paymentDueAt: null,
  items: [
    {
      kind: 'product',
      variantId: '01a27d00-0000-7000-8000-000000000002',
      name: 'Кеди',
      sku: 'SNK-1',
      attributes: {},
      measure: 'piece',
      pricePerMetre: null,
      unitPrice: { amount: 90_000, currency: 'UAH' },
      quantity: 1,
      lineTotal: { amount: 90_000, currency: 'UAH' },
    },
  ],
  subtotal: { amount: 90_000, currency: 'UAH' },
  discount: { amount: 0, currency: 'UAH' },
  shipping: { amount: 0, currency: 'UAH' },
  total: { amount: 90_000, currency: 'UAH' },
  delivery: {
    carrier: 'nova_poshta',
    kind: 'branch',
    number: '1',
    name: 'Відділення №1',
    shortAddress: 'вул. Пирогівський шлях, 135',
    city: 'Київ',
    region: 'Київська',
  },
  customerNote: null,
  payment: { state: 'paid' },
  timeline: [{ status: 'paid', at: '2026-12-16T10:00:00.000Z' }],
};

const uk: OrderEmailContext = {
  frame: TEST_FRAME,
  photos: new Map<string, string>(),
  order,
  locale: 'uk',
  firstName: 'Олена',
  customerNote: null,
  orderUrl: 'https://shop.example.ua/orders/1',
  guestWithoutToken: false,
};
const en: OrderEmailContext = { ...uk, locale: 'en' };

/** The same order while its money is on the way back. */
function refundPending(context: OrderEmailContext): OrderEmailContext {
  return { ...context, order: { ...context.order, status: 'refund_pending' } };
}
const total = formatMoney(90_000, 'UAH', 'uk');

describe('order update emails (#265)', () => {
  it('lists what was ordered with its photo, without prices', () => {
    const photos = new Map([
      ['01a27d00-0000-7000-8000-000000000002', 'https://media.example/a-email.jpg'],
    ]);
    const email = renderOrderShipped({ ...uk, photos }, null);
    expect(email.text).toContain('Товари:\n- Кеди × 1\n');
    expect(email.html).toContain('<img src="https://media.example/a-email.jpg"');
    expect(email.html).toContain('>Кеди × 1</td>');
    expect(email.text).not.toContain(total);
    expect(renderOrderShipped(en, null).text).toContain('Items:\n- Кеди × 1');
    // An excess payment is not about the goods.
    const excess = renderExcessPayment({ ...uk, photos }, { amount: 90_000, reason: 'duplicate' });
    expect(`${excess.text}${excess.html}`).not.toContain('Кеди');
  });

  it('payment received: the amount, and the fiscal receipt comes separately', () => {
    const email = renderOrderPaid(uk);
    expect(email.subject).toBe('Оплату замовлення №100123 отримано');
    expect(email.text).toContain(`Ми отримали оплату ${total} за замовлення №100123`);
    expect(email.text).toContain('Фіскальний чек надійде окремим листом.');
    expect(email.text).toContain('Переглянути замовлення: https://shop.example.ua/orders/1');
    expect(email.html).toContain('href="https://shop.example.ua/orders/1"');
    expect(renderOrderPaid(en).subject).toBe('Payment for order No. 100123 received');
  });

  it('switched to cash on delivery: the old deadline is gone, and what is paid where (#476 U8)', () => {
    const email = renderOrderSwitchedToCod(uk);
    expect(email.subject).toBe('Замовлення №100123: оплата при отриманні');
    expect(email.text).toContain('строк оплати з попереднього листа вже не діє');
    expect(email.text).toContain(`Сума до сплати: ${total}.`);
    expect(email.text).toContain('Доставка оплачується окремо');
    const english = renderOrderSwitchedToCod(en);
    expect(english.subject).toBe('Order No. 100123: pay on collection');
    expect(english.text).toContain('the payment deadline in our earlier email no longer applies');
    expect(english.text).toContain(`Amount to pay: ${formatMoney(90_000, 'UAH', 'en')}.`);
  });

  it('shipped: the waybill number and the pickup point; no number line without one', () => {
    const email = renderOrderShipped(uk, '20450000012345');
    expect(email.subject).toBe('Замовлення №100123 в дорозі');
    expect(email.text).toContain('Номер накладної: 20450000012345');
    expect(email.text).toContain('Пункт отримання: Відділення №1, Київ');
    expect(renderOrderShipped(uk, null).text).not.toContain('Номер накладної');
    expect(renderOrderShipped(en, '20450000012345').text).toContain(
      'Waybill number: 20450000012345',
    );
  });

  it('cancelled: a refund line only when money will go back, with no promised days', () => {
    expect(renderOrderCancelled(uk).text).not.toContain('повернемо');
    const paid = renderOrderCancelled(refundPending(uk));
    expect(paid.subject).toBe('Замовлення №100123 скасовано');
    expect(paid.text).toContain(`Ми повернемо ${total}.`);
    expect(paid.text).toContain('Банку може знадобитися кілька днів');
    expect(paid.text).not.toMatch(/\d+\s*(робочих\s*)?дн/);
    expect(renderOrderCancelled(refundPending(en)).text).toContain(
      `We will refund ${formatMoney(90_000, 'UAH', 'en')}.`,
    );
  });

  it('return received: the refund is on its way', () => {
    const email = renderReturnReceived(refundPending(uk));
    expect(email.subject).toBe('Повернення замовлення №100123');
    expect(email.text).toContain('Ми отримали повернення замовлення №100123.');
    expect(email.text).toContain(`Ми повернемо ${total}.`);
    // Late, once the money is back: no promise of it.
    const refunded = { ...uk, order: { ...order, status: 'refunded' as const } };
    expect(renderReturnReceived(refunded).text).not.toContain('повернемо');
  });

  it('refunded: to the card, or by bank transfer for cash on delivery', () => {
    const card = renderOrderRefunded(uk, { amount: 90_000, method: 'provider' });
    expect(card.subject).toBe('Кошти за замовлення №100123 повернено');
    expect(card.text).toContain(`Ми повернули ${total} на картку`);
    const transfer = renderOrderRefunded(uk, { amount: 90_000, method: 'bank_transfer' });
    expect(transfer.text).toContain('банківським переказом');
    expect(renderOrderRefunded(en, { amount: 90_000, method: 'provider' }).subject).toBe(
      'Refund for order No. 100123',
    );
  });

  describe('a payment the order could not use (#433 R9)', () => {
    const cancelled = (context: OrderEmailContext) => ({
      ...context,
      order: { ...order, status: 'cancelled' as const },
    });

    it('says why the money goes back, how much, and why two receipts come', () => {
      const email = renderExcessPayment(cancelled(uk), {
        amount: 90_000,
        reason: 'order_not_payable',
      });
      expect(email.subject).toBe('Повертаємо оплату за замовлення №100123');
      expect(email.text).toContain(
        `Ми отримали ${total} за замовлення №100123, але його вже скасовано.`,
      );
      expect(email.text).toContain('Повертаємо всю суму на картку');
      expect(email.text).toContain('два фіскальні чеки: про оплату і про повернення');
      expect(email.text).not.toMatch(/\d+\s*(робочих\s*)?дн/);

      const english = renderExcessPayment(cancelled(en), {
        amount: 90_000,
        reason: 'order_not_payable',
      });
      expect(english.subject).toBe('We are returning your payment for order No. 100123');
      expect(english.text).toContain('but the order had already been cancelled.');
      expect(english.text).toContain('two fiscal receipts');
    });

    it.each([
      ['paid twice', uk, 'duplicate', 'але його вже було оплачено раніше.', 'already been paid'],
      [
        'cancelled after it was paid twice',
        cancelled(uk),
        'duplicate',
        'але його вже було оплачено раніше.',
        'already been paid',
      ],
      [
        'now cash on delivery',
        { ...uk, order: { ...order, paymentMethod: 'cod' as const, status: 'confirmed' as const } },
        'order_not_payable',
        'але для нього вже обрано оплату при отриманні.',
        'cash on delivery',
      ],
      [
        'anything else, e.g. another sum',
        { ...uk, order: { ...order, status: 'pending_payment' as const } },
        'order_not_payable',
        'але не змогли зарахувати цю оплату.',
        'could not use this payment',
      ],
    ] as const)('%s', (_case, context, reason, ukrainian, english) => {
      const payment = { amount: 90_000, reason };
      expect(renderExcessPayment(context, payment).text).toContain(ukrainian);
      expect(renderExcessPayment({ ...context, locale: 'en' }, payment).text).toContain(english);
    });
  });

  it('escapes the customer name and keeps the guest note', () => {
    const email = renderOrderPaid({ ...uk, firstName: '<b>Олена</b>', guestWithoutToken: true });
    expect(email.html).toContain('&lt;b&gt;Олена&lt;/b&gt;');
    expect(email.html).not.toContain('<b>Олена');
    expect(email.text).toContain('Відкрийте посилання в тому браузері');
  });
});

describe('staff alert email (#265)', () => {
  it('names the problem and the order, lists the facts, says what to do', () => {
    const email = renderStaffAlert(
      {
        title: 'Зайва оплата',
        orderNumber: 100123,
        facts: [
          ['Сума', '900,00 ₴'],
          ['Причина', '<двічі>'],
        ],
        action: 'Перевірте повернення.',
      },
      'Льон',
    );
    expect(email.subject).toBe('[Льон] Зайва оплата: замовлення №100123');
    expect(email.text).toBe(
      'Зайва оплата\n\nЗамовлення: №100123\nСума: 900,00 ₴\nПричина: <двічі>\n\nПеревірте повернення.',
    );
    expect(email.html).toContain('&lt;двічі&gt;');
    expect(
      renderStaffAlert({ title: 'Тест', orderNumber: null, facts: [], action: 'x' }, 'Льон')
        .subject,
    ).toBe('[Льон] Тест');
  });
});
