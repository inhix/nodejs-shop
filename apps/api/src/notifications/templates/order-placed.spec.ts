import type { Order } from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import { TEST_FRAME } from '../../../test/support/email-frame.js';
import { escapeHtml, formatLineQuantity, formatMoney } from './format.js';
import { renderOrderPlaced } from './order-placed.js';

const order: Order = {
  id: '01a27d00-0000-7000-8000-000000000001',
  number: 100123,
  status: 'pending_payment',
  paymentMethod: 'card',
  placedAt: '2026-12-16T10:00:00.000Z',
  paymentDueAt: '2026-12-16T10:30:00.000Z',
  items: [
    {
      kind: 'product',
      variantId: '01a27d00-0000-7000-8000-000000000002',
      name: 'Кеди <білі>',
      sku: 'SNK-1',
      attributes: {},
      measure: 'piece',
      pricePerMetre: null,
      unitPrice: { amount: 45_000, currency: 'UAH' },
      quantity: 2,
      lineTotal: { amount: 90_000, currency: 'UAH' },
    },
  ],
  subtotal: { amount: 90_000, currency: 'UAH' },
  discount: { amount: 5_000, currency: 'UAH' },
  shipping: { amount: 0, currency: 'UAH' },
  total: { amount: 85_000, currency: 'UAH' },
  delivery: {
    carrier: 'nova_poshta',
    kind: 'branch',
    number: '1',
    name: 'Відділення №1: вул. Пирогівський шлях, 135',
    shortAddress: 'вул. Пирогівський шлях, 135',
    city: 'Київ',
    region: 'Київська',
  },
  customerNote: null,
  payment: { state: 'not_started' },
  timeline: [{ status: 'pending_payment', at: '2026-12-16T10:00:00.000Z' }],
};

const input = {
  frame: TEST_FRAME,
  photos: new Map<string, string>(),
  order,
  locale: 'uk' as const,
  firstName: 'Олена',
  customerNote: null,
  orderUrl: 'https://shop.example.ua/orders/1#token=abc',
  guestWithoutToken: false,
};

describe('order confirmation email (#263)', () => {
  it('writes the order in Ukrainian: lines, totals, delivery, the payment deadline and the link', () => {
    const email = renderOrderPlaced(input);
    expect(email.subject).toBe('Замовлення №100123 прийнято');
    expect(email.text).toContain('Вітаємо, Олена!');
    expect(email.text).toContain(`- Кеди <білі> × 2: ${formatMoney(90_000, 'UAH', 'uk')}`);
    expect(email.html).toContain(`>${escapeHtml(formatMoney(90_000, 'UAH', 'uk'))}</td>`);
    expect(email.html).not.toContain(escapeHtml(formatMoney(45_000, 'UAH', 'uk')));
    expect(email.text).toContain(`Знижка: −${formatMoney(5_000, 'UAH', 'uk')}`);
    expect(email.text).not.toContain('Доставка: 0');
    expect(email.text).toContain(`Разом: ${formatMoney(85_000, 'UAH', 'uk')}`);
    expect(email.text).toContain(
      'Доставка Новою поштою: Відділення №1: вул. Пирогівський шлях, 135, Київ',
    );
    // 10:30 UTC is 12:30 in Kyiv.
    expect(email.text).toContain('Оплатіть замовлення карткою до 16.12.2026, 12:30');
    expect(email.text).toContain(
      'Переглянути замовлення: https://shop.example.ua/orders/1#token=abc',
    );
  });

  it('shows the note where the caller allows it, as text (#705)', () => {
    const customerNote = 'Одним <b>шматком</b>\nДякую';
    const email = renderOrderPlaced({ ...input, customerNote });
    expect(email.text).toContain(`Ваш коментар: ${customerNote}`);
    expect(email.html).toContain('Ваш коментар: Одним &lt;b&gt;шматком&lt;/b&gt;');
    // Only the caller knows whether the address is confirmed.
    const unconfirmed = renderOrderPlaced({ ...input, order: { ...order, customerNote } });
    expect(`${unconfirmed.text}${unconfirmed.html}`).not.toMatch(/коментар|шматком/);
  });

  it('writes English for an English order, and COD instead of a deadline', () => {
    const email = renderOrderPlaced({
      ...input,
      locale: 'en',
      order: {
        ...order,
        paymentMethod: 'cod',
        status: 'confirmed',
        paymentDueAt: null,
        discount: { amount: 0, currency: 'UAH' },
        total: { amount: 90_000, currency: 'UAH' },
      },
    });
    expect(email.subject).toBe('Order No. 100123 received');
    // No discount, no discount line.
    expect(email.text).not.toContain('Discount');
    expect(email.html).not.toContain('Discount');
    expect(email.text).toContain('Pay on collection at Nova Poshta.');
    expect(email.text).not.toContain('before');
  });

  it('escapes customer data in the HTML part', () => {
    const email = renderOrderPlaced({ ...input, firstName: '<script>alert(1)</script>' });
    expect(email.html).not.toContain('<script>');
    expect(email.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(email.html).toContain('Кеди &lt;білі&gt;');
    expect(email.html).toContain('href="https://shop.example.ua/orders/1#token=abc"');
    expect(email.html.startsWith('<!DOCTYPE html>\n<html lang="uk">')).toBe(true);
  });

  it('tells a guest without a token how to open the order', () => {
    const email = renderOrderPlaced({
      ...input,
      orderUrl: 'https://shop.example.ua/orders/1',
      guestWithoutToken: true,
    });
    expect(email.text).toContain('Відкрийте посилання в тому браузері');
    expect(email.html).toContain('Відкрийте посилання в тому браузері');
  });

  it('formats money from kopiykas and escapes every HTML-special character', () => {
    expect(formatMoney(123_450, 'UAH', 'uk')).toMatch(/^1\s234,50\s₴$/);
    expect(escapeHtml(`<a href="x" title='y'>&</a>`)).toBe(
      '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;',
    );
  });

  it('tells two colours of one fabric apart (#433 R7)', () => {
    const [item] = order.items;
    if (item === undefined) throw new Error('No line');
    const colours = {
      ...order,
      items: ['синій', '<білий>'].map((color) => ({
        ...item,
        name: 'Льон',
        attributes: { color },
      })),
    };
    const email = renderOrderPlaced({ ...input, order: colours });
    expect(email.text).toContain('- Льон, синій × 2:');
    expect(email.text).toContain('- Льон, <білий> × 2:');
    expect(email.html).toContain('Льон, синій × 2</td>');
    expect(email.html).toContain('Льон, &lt;білий&gt; × 2</td>');
  });

  it('names a sample as one, with its colour (ADR 0034)', () => {
    const withSample = {
      ...order,
      items: [
        {
          kind: 'sample' as const,
          variantId: '01a27d00-0000-7000-8000-000000000004',
          name: 'Льон <м’який>',
          sku: 'FAB-2',
          attributes: { color: 'синій' },
          measure: 'piece' as const,
          pricePerMetre: null,
          unitPrice: { amount: 2_500, currency: 'UAH' },
          quantity: 1,
          lineTotal: { amount: 2_500, currency: 'UAH' },
        },
      ],
    };
    const uk = renderOrderPlaced({ ...input, order: withSample });
    expect(uk.text).toContain('- Зразок: Льон <м’який>, синій × 1:');
    expect(uk.html).toContain('Зразок: Льон &lt;м’який&gt;, синій × 1');
    expect(renderOrderPlaced({ ...input, order: withSample, locale: 'en' }).text).toContain(
      '- Sample: ',
    );
  });

  it("writes fabric as a length in the order's language, and pieces as a count (ADR 0032)", () => {
    const fabric = {
      ...order,
      items: [
        ...order.items,
        {
          kind: 'product' as const,
          variantId: '01a27d00-0000-7000-8000-000000000003',
          name: 'Льон',
          sku: 'FAB-1',
          attributes: {},
          measure: 'length' as const,
          pricePerMetre: { amount: 24_550, currency: 'UAH' },
          unitPrice: { amount: 2455, currency: 'UAH' },
          quantity: 13,
          lineTotal: { amount: 31_915, currency: 'UAH' },
        },
      ],
    };
    const uk = renderOrderPlaced({ ...input, order: fabric });
    expect(uk.text).toContain('Льон 1,3 м:');
    expect(uk.text).toContain('Кеди <білі> × 2:');
    expect(uk.html).toContain('Льон 1,3 м</td>');
    expect(renderOrderPlaced({ ...input, order: fabric, locale: 'en' }).text).toContain(
      'Льон 1.3 m:',
    );
    expect(formatLineQuantity('length', 10, 'uk')).toBe('1 м');
    expect(formatLineQuantity('piece', 3, 'en')).toBe('× 3');
  });

  it('shows the photo of a product that has one, and lists the others without', () => {
    const url = 'https://media.example/a"b-email.jpg';
    const email = renderOrderPlaced({
      ...input,
      photos: new Map([['01a27d00-0000-7000-8000-000000000002', url]]),
    });
    expect(email.html).toContain(`<img src="${escapeHtml(url)}" alt="" width="64" height="64"`);
    expect(email.html).not.toContain(url);
    expect(email.text).toBe(renderOrderPlaced(input).text);
    expect(renderOrderPlaced(input).html).not.toContain('width="64"');
  });
});
