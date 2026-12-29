import { redirect } from 'next/navigation';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import type { ComponentProps, ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import messages from '../../messages/uk.json';
import { CategoryForm } from '../categories/category-form';
import { DiscountForm } from '../discounts/discount-form';
import { CodBlockForms } from '../orders/cod-block-forms';
import { DeliveryForm } from '../orders/delivery-form';
import { OrderActionForms } from '../orders/order-action-forms';
import { OrderStaffNotes } from '../orders/order-staff-notes';
import { WaybillForms } from '../orders/waybill-forms';
import { NewProductForm } from '../products/new-product-form';
import { ProductForm } from '../products/product-form';
import { StockForm } from '../products/stock-form';
import { VariantForm } from '../products/variant-form';
import { StepForm } from '../second-factor/step';
import { ContactLinksForm } from '../settings/contact-links-form';
import { LanguagesForm } from '../settings/languages-form';
import { BulkForm } from '../waybills/bulk-form';
import { answerOr } from '@shop/next-session/lost-answer';

type Action = (previous: object, form: FormData) => Promise<object>;

/** What a form gave `useActionState`: nothing here can press its button. */
const given = vi.hoisted(() => ({ actions: [] as unknown[] }));
vi.mock('react', async (original) => {
  const react = await original<object>();
  const useActionState = (action: unknown, state: unknown) => {
    given.actions.push(action);
    return [state, () => undefined, false];
  };
  return { ...react, useActionState };
});

const noAnswer = vi.hoisted(() => () => Promise.reject(new TypeError('Failed to fetch')));
vi.mock('../orders/order-actions', () => ({ runOrderAction: noAnswer }));
vi.mock('../orders/cod-block-actions', () => ({ changeCodBlock: noAnswer }));
vi.mock('../orders/delivery-actions', () => ({ changeDelivery: noAnswer, findPoints: noAnswer }));
vi.mock('../orders/staff-note-actions', () => ({ changeStaffNotes: noAnswer }));
vi.mock('../orders/waybill-actions', () => ({ changeWaybill: noAnswer }));
vi.mock('../waybills/bulk-actions', () => ({ createWaybills: noAnswer }));
vi.mock('../products/product-form-actions', () => ({
  createProduct: noAnswer,
  saveProduct: noAnswer,
}));
vi.mock('../products/variant-actions', () => ({ saveVariant: noAnswer, setStock: noAnswer }));
vi.mock('../categories/category-form-actions', () => ({ saveCategory: noAnswer }));
vi.mock('../settings/contact-links-actions', () => ({ saveContactLinks: noAnswer }));
vi.mock('../settings/languages-actions', () => ({ saveLanguages: noAnswer }));
vi.mock('../discounts/discount-actions', () => ({
  createDiscount: noAnswer,
  saveDiscount: noAnswer,
}));

const orderId = '01937a5e-0000-7000-8000-000000000001';
const PRODUCT = {
  id: orderId,
  name: { uk: 'Льон' },
  description: null,
  categoryId: orderId,
  status: 'draft',
  slug: 'lon',
  details: null,
  samplePrice: null,
  variants: [],
};
const VARIANT = {
  id: orderId,
  measure: 'piece',
  stock: { onHand: 1, reserved: 0, available: 1 },
} as const;

describe('an answer lost between the browser and the admin app', () => {
  beforeEach(() => {
    given.actions = [];
  });

  const order: ComponentProps<typeof OrderActionForms> = {
    orderId,
    number: 1_042,
    allowed: ['cancel'],
    method: 'card',
    money: 'held',
    refunds: [],
    receipts: [],
  };
  const create = 'create_shipment' as const;
  const waybill = { orderId, allowed: [create], shipment: null, toLocker: false };
  it.each<[string, ReactElement, Record<string, string>, object]>([
    [
      'an order action',
      createElement(OrderActionForms, order),
      { action: 'cancel', text: 'Немає в наявності' },
      // No refund named, not an empty one: the form would not know itself again.
      { action: 'cancel', refundId: undefined, result: 'unavailable', typed: 'Немає в наявності' },
    ],
    [
      'the number of a transfer',
      createElement(OrderActionForms, order),
      { action: 'record_refund', refundId: orderId, text: 'П-17' },
      { action: 'record_refund', refundId: orderId, result: 'unavailable', typed: 'П-17' },
    ],
    [
      'the number of a receipt',
      createElement(OrderActionForms, order),
      { action: 'record_receipt', receiptId: orderId, text: 'FN-1' },
      { action: 'record_receipt', receiptId: orderId, result: 'unavailable', typed: 'FN-1' },
    ],
    [
      'a block',
      createElement(CodBlockForms, { phone: '+380671234567', userId: null, blocks: [] }),
      { target: 'account', blockReason: 'Не забирає посилки' },
      { action: 'block', target: 'account', result: 'unavailable', typed: 'Не забирає посилки' },
    ],
    [
      'a note for colleagues',
      createElement(OrderStaffNotes, { orderId, notes: [], staffId: null }),
      { orderId, staffNote: 'Не відповідає' },
      { action: 'add', result: 'unavailable', typed: 'Не відповідає' },
    ],
    [
      'the delivery',
      createElement(DeliveryForm, {
        orderId,
        customer: { lastName: 'Коваль', phone: '+380671234567' } as never,
        delivery: null,
        cod: false,
        allowed: true,
      }),
      { lastName: 'Ковальчук' },
      { result: 'unavailable', typed: { lastName: 'Ковальчук' } },
    ],
    [
      'a waybill',
      createElement(WaybillForms, waybill),
      { action: 'create', weightKg: '1,5' },
      { refusal: 'unavailable', typed: { weightKg: '1,5' } },
    ],
    [
      'several waybills',
      createElement(BulkForm, { orders: [], empty: '' }),
      { 'common.widthCm': '20', [`weightKg.${orderId}`]: '1,5' },
      {
        problem: 'unavailable',
        typed: { 'common.widthCm': '20', [`weightKg.${orderId}`]: '1,5' },
      },
    ],
    [
      'a new product',
      createElement(NewProductForm, { categories: [], categoryId: undefined, templates: [] }),
      { nameUk: 'Льон', price: '250' },
      { problem: 'unavailable', typed: { nameUk: 'Льон', price: '250' } },
    ],
    [
      'a product',
      createElement(ProductForm, {
        product: PRODUCT as never,
        categories: [],
        canSuggest: false,
        templates: [],
      }),
      { nameUk: 'Льон', descriptionUk: 'Щільний льон' },
      { problem: 'unavailable', typed: { nameUk: 'Льон', descriptionUk: 'Щільний льон' } },
    ],
    [
      'a variant',
      createElement(VariantForm, { productId: orderId, measure: 'length' }),
      { sku: 'LEN-1' },
      { problem: 'unavailable', typed: { sku: 'LEN-1' } },
    ],
    [
      'the stock',
      createElement(StockForm, { variant: VARIANT as never }),
      { available: '12', reason: 'correction' },
      { problem: 'unavailable', typed: { available: '12', reason: 'correction' } },
    ],
    [
      'a category',
      createElement(CategoryForm, { parents: [] }),
      { nameUk: 'Льон' },
      { problem: 'unavailable', typed: { nameUk: 'Льон' } },
    ],
    [
      'a discount code',
      createElement(DiscountForm),
      { code: 'ZYMA', value: '10' },
      { problem: 'unavailable', typed: { code: 'ZYMA', value: '10' } },
    ],
  ])(
    'keeps what was typed for %s, and says it may have worked',
    async (_name, form, typed, state) => {
      renderToStaticMarkup(
        createElement(NextIntlClientProvider, { locale: 'uk', messages, children: form }),
      );
      expect(given.actions).toHaveLength(1);
      const data = new FormData();
      for (const [name, value] of Object.entries(typed)) data.set(name, value);
      expect(await (given.actions[0] as Action)({}, data)).toMatchObject(state);
    },
  );

  it.each([
    ['the contact links', createElement(ContactLinksForm, { links: { version: 1, links: [] } })],
    ['the languages', createElement(LanguagesForm, { languages: { version: 1, off: [] } })],
  ])('says for %s that they may be saved', async (_name, form) => {
    renderToStaticMarkup(
      createElement(NextIntlClientProvider, { locale: 'uk', messages, children: form }),
    );
    expect(await (given.actions[0] as Action)({}, new FormData())).toEqual({
      result: 'unavailable',
    });
  });

  it('says at a second-factor step that it may have worked', async () => {
    const step = createElement(StepForm, {
      send: noAnswer,
      lost: 'confirmLost',
      onDone: () => undefined,
      onCancel: () => undefined,
      submit: '',
      children: () => null,
    });
    renderToStaticMarkup(
      createElement(NextIntlClientProvider, { locale: 'uk', messages, children: step }),
    );
    expect(await (given.actions[0] as Action)({}, new FormData())).toEqual({
      problem: 'confirmLost',
    });
  });

  it('still follows a redirect, which arrives as an error', async () => {
    const leaving = answerOr(
      () => Promise.resolve().then(() => redirect('/products')),
      () => 'lost',
    );
    await expect(leaving).rejects.toThrow('NEXT_REDIRECT');
  });

  it('tells staff to load an old page again before they repeat an action', () => {
    const { OrderActions, CodBlock, Waybill, Delivery } = messages;
    expect(Delivery.results.unavailable).toMatch(/оновіть сторінку/i);
    for (const { refusals } of [OrderActions, CodBlock, Waybill]) {
      expect(refusals.unavailable).toMatch(/оновіть сторінку/i);
    }
  });
});
