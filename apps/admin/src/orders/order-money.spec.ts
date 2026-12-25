import {
  EXCESS_REASONS,
  FISCAL_RECEIPT_KINDS,
  FISCAL_RECEIPT_STATUSES,
  PAYMENT_PROVIDERS,
  PAYMENT_STATUSES,
  REFUND_REASONS,
  REFUND_STATUSES,
  SHIPMENT_STATUSES,
} from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import messages from '../../messages/uk.json';
import { OWN_REASONS } from './failure-reason';
import { payment, receipt, refund, shipment, shown, uah } from './order-example';

const { OrderMoney: money, OrderWaybill: waybill } = messages;

describe('payments, refunds and receipts', () => {
  it('has words for every value the API can send', () => {
    for (const status of PAYMENT_STATUSES)
      expect(shown({ payments: [payment({ status })] })).toContain(money.paymentStatus[status]);
    for (const provider of PAYMENT_PROVIDERS)
      expect(shown({ payments: [payment({ provider })] })).toContain(money.providers[provider]);
    for (const excessReason of EXCESS_REASONS)
      expect(shown({ payments: [payment({ excessReason })] })).toContain(
        money.excess[excessReason],
      );
    for (const status of REFUND_STATUSES)
      expect(shown({ refunds: [refund({ status })] })).toContain(money.refundStatus[status]);
    for (const reason of REFUND_REASONS)
      expect(shown({ refunds: [refund({ reason })] })).toContain(money.refundReason[reason]);
    for (const status of FISCAL_RECEIPT_STATUSES)
      expect(shown({ receipts: [receipt({ status })] })).toContain(money.receiptStatus[status]);
    for (const kind of FISCAL_RECEIPT_KINDS)
      expect(shown({ receipts: [receipt({ kind })] })).toContain(money.receiptKind[kind]);
  });

  it("explains the shop's own codes and shows a provider's as it is", () => {
    for (const code of OWN_REASONS) {
      const page = shown({ payments: [payment({ status: 'failed', failureReason: code })] });
      expect(page).toContain(money.reasons[code]);
      expect(page).not.toContain(code);
    }
    expect(shown({ refunds: [refund({ status: 'failed', failureReason: 'err.59' })] })).toContain(
      'Код помилки: err.59',
    );
  });

  it('tells a cash-on-delivery payment and transfer that wait from ones in progress', () => {
    const cod = payment({ method: 'cod', provider: 'nova_poshta', status: 'created' });
    expect(shown({ payments: [cod] })).toContain(money.codWaiting);
    // A cancelled order, or a parcel nobody collected: that money will never come.
    for (const status of ['cancelled', 'returned'] as const) {
      const page = shown({ status, payments: [cod] });
      expect(page).toContain(money.codNeverPaid);
      expect(page).not.toContain(money.codWaiting);
    }
    const transfer = refund({ method: 'bank_transfer', status: 'pending' });
    expect(shown({ refunds: [transfer] })).toContain(money.transferWaiting);
  });

  it('says who recorded a bank transfer and its number', () => {
    const page = shown({
      refunds: [
        refund({
          method: 'bank_transfer',
          reference: 'ПН-2026-00123',
          recordedByName: 'Тестова Марія',
        }),
      ],
    });
    expect(page).toContain('ПН-2026-00123');
    expect(page).toContain('Тестова Марія');
  });

  it('says who issued a receipt by hand, and no longer why the shop could not (#433 R3)', () => {
    const page = shown({
      receipts: [
        receipt({
          fiscalCode: 'FN-HAND',
          issuedAt: null,
          failureReason: 'total_mismatch',
          recordedAt: '2026-12-25T10:00:00.000Z',
          recordedByName: 'Тестова Марія',
        }),
      ],
    });
    expect(page).toContain(`${money.receiptKind.sale}: ${money.issuedByHand}`);
    expect(page).toContain('FN-HAND');
    expect(page).toContain('Тестова Марія');
    expect(page).toContain('dateTime="2026-12-25T10:00:00.000Z"');
    expect(page).not.toContain(money.reasons.total_mismatch);
  });

  it('links the tax receipt, but only over https', () => {
    const taxUrl = 'https://cabinet.tax.gov.ua/cashregs/check?id=1';
    expect(shown({ receipts: [receipt({ taxUrl })] })).toContain(`href="${taxUrl}"`);
    expect(shown({ receipts: [receipt({ taxUrl: 'javascript:alert(1)' })] })).not.toContain(
      'alert(1)',
    );
  });

  it('says when nobody has tried to pay, without empty lists of refunds and receipts', () => {
    const page = shown();
    expect(page).toContain(money.noPayments);
    expect(page).not.toContain(money.refunds);
    expect(page).not.toContain(money.receipts);
  });
});

describe('the waybill', () => {
  it('has words for every status, and says when there is none', () => {
    for (const status of SHIPMENT_STATUSES)
      expect(shown({ shipment: shipment({ status }) })).toContain(waybill.status[status]);
    expect(shown()).toContain(waybill.none);
  });

  it("shows the number, Nova Poshta's words, the parcel and the day it should arrive", () => {
    const page = shown({
      shipment: shipment({
        waybillNumber: '20600000002545',
        carrierStatus: 'Прибув на відділення',
        returnWaybillNumber: '20600000009999',
        weightKg: 1.5,
        deliveryCost: uah(9_000),
        estimatedDeliveryDate: '2026-12-31',
        errorCodes: ['20000100101'],
      }),
    });
    for (const text of [
      '20600000002545',
      'Нова пошта: Прибув на відділення',
      '20600000009999',
      '1,5 кг, 30 × 20 × 10 см',
      '90,00 ₴',
      '31.12.2026',
      '20000100101',
    ]) {
      expect(page).toContain(text);
    }
  });
});
