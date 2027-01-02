import { LOCALES } from '@shop/contracts';
import type { Locale, Order } from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import { TEST_FRAME } from '../../../test/support/email-frame.js';
import type { OrderEmailContext } from '../order-emails.service.js';
import { renderBackInStock } from './back-in-stock.js';
import { renderEmailVerification } from './email-verification.js';
import { formatKyivTime, formatLineQuantity, formatMoney } from './format.js';
import type { RenderedEmail } from './format.js';
import { renderOrderPlaced } from './order-placed.js';
import {
  renderExcessPayment,
  renderOrderCancelled,
  renderOrderPaid,
  renderOrderRefunded,
  renderOrderShipped,
  renderOrderSwitchedToCod,
  renderParcelUndelivered,
  renderReturnReceived,
} from './order-updates.js';
import { renderPasswordChanged } from './password-changed.js';
import { renderPasswordReset } from './password-reset.js';
import { renderSecondFactorChanged } from './second-factor-changed.js';

const money = (amount: number) => ({ amount, currency: 'UAH' });
const AT = '2026-12-24T16:30:00.000Z';
const frame = TEST_FRAME;
const PASSWORD_URL = 'https://shop.example/ru/reset-password';

/** Names, places and links in Latin letters, so every Cyrillic word is the shop's own. */
function order(locale: Locale): OrderEmailContext {
  const view: Order = {
    id: '01a27d00-0000-7000-8000-000000000001',
    number: 100123,
    status: 'refund_pending',
    paymentMethod: 'card',
    placedAt: AT,
    paymentDueAt: AT,
    items: [
      {
        kind: 'sample',
        variantId: '01a27d00-0000-7000-8000-000000000002',
        name: 'Linen',
        sku: 'LEN-1',
        attributes: {},
        measure: 'piece',
        pricePerMetre: null,
        unitPrice: money(2_000),
        quantity: 1,
        lineTotal: money(2_000),
      },
    ],
    subtotal: money(2_000),
    discount: money(100),
    shipping: money(5_000),
    total: money(6_900),
    delivery: {
      carrier: 'nova_poshta',
      kind: 'branch',
      number: '1',
      name: 'Branch 1',
      shortAddress: 'Street 1',
      city: 'Kyiv',
      region: 'Kyiv',
    },
    customerNote: null,
    payment: { state: 'paid' },
    timeline: [],
  };
  return {
    frame,
    photos: new Map<string, string>(),
    order: view,
    locale,
    firstName: 'Ann',
    customerNote: 'Note',
    orderUrl: 'https://shop.example/ru/orders/1',
    guestWithoutToken: true,
  };
}

/** Every email a customer or a member of staff can get, in every variant. */
function everyEmail(locale: Locale): RenderedEmail[] {
  const context = order(locale);
  const pending = { ...context.order, status: 'pending_payment' as const };
  const account = { frame, locale, firstName: 'Ann', at: AT, newPasswordUrl: PASSWORD_URL };
  return [
    renderOrderPlaced(context),
    renderOrderPlaced({ ...context, order: pending }),
    renderOrderPlaced({ ...context, order: { ...pending, paymentMethod: 'cod' } }),
    renderOrderPaid(context),
    renderOrderSwitchedToCod(context),
    renderOrderShipped(context, '20450000000001'),
    renderOrderCancelled(context),
    renderReturnReceived(context),
    renderParcelUndelivered(context),
    renderOrderRefunded(context, { amount: 6_900, method: 'provider' }),
    renderOrderRefunded(context, { amount: 6_900, method: 'bank_transfer' }),
    ...(['confirmed', 'cancelled', 'paid'] as const).map((status) =>
      renderExcessPayment(
        { ...context, order: { ...context.order, status, paymentMethod: 'cod' } },
        { amount: 6_900, reason: status === 'paid' ? 'duplicate' : null },
      ),
    ),
    renderExcessPayment(context, { amount: 6_900, reason: null }),
    renderBackInStock({
      frame,
      locale,
      productName: 'Linen',
      attributes: { color: 'blue' },
      productUrl: PASSWORD_URL,
      stopUrl: PASSWORD_URL,
    }),
    renderEmailVerification({ frame, locale, verifyUrl: PASSWORD_URL }),
    renderPasswordReset({ frame, locale, firstName: null, resetUrl: PASSWORD_URL }),
    renderPasswordReset({
      frame,
      locale,
      firstName: 'Ann',
      resetUrl: PASSWORD_URL,
      reason: 'second_factor_reset',
    }),
    ...(['changed', 'reset'] as const).map((change) =>
      renderPasswordChanged({ ...account, change }),
    ),
    ...(
      ['enabled', 'replaced', 'reset', 'recovery_code_used', 'recovery_codes_replaced'] as const
    ).map((change) => renderSecondFactorChanged({ ...account, change })),
  ];
}

describe('emails in Russian (#729)', () => {
  it('have no Ukrainian left in them, nor Russian in the Ukrainian ones', () => {
    // Letters only one of the two languages has.
    for (const { subject, text, html } of everyEmail('ru')) {
      expect(`${subject}\n${text}\n${html}`).not.toMatch(/[іїєґ]/i);
      expect(html).toContain('<html lang="ru">');
    }
    for (const { subject, text } of everyEmail('uk')) {
      expect(`${subject}\n${text}`).not.toMatch(/[ыэёъ]/i);
    }
  });

  it('say the same in every language: as many lines, and the same numbers and links', () => {
    const facts = ({ text }: RenderedEmail) => ({
      lines: text.split('\n').length,
      links: text.match(/https:\S+/g),
      waybill: text.includes('20450000000001'),
    });
    const [uk = [], ...others] = LOCALES.map((locale) => everyEmail(locale).map(facts));
    for (const other of others) expect(other).toEqual(uk);
  });

  it('writes amounts, lengths and times as in Ukraine', () => {
    expect(formatMoney(123_450, 'UAH', 'ru').replaceAll(/\s/g, ' ')).toBe('1 234,50 ₴');
    expect(formatLineQuantity('length', 13, 'ru')).toBe('1,3 м');
    expect(formatKyivTime(AT, 'ru')).toBe('24.12.2026, 18:30');
    expect(renderOrderPlaced(order('ru')).text).toContain('- Образец: Linen × 1');
  });
});
