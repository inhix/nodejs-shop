import { CLOSED_ORDER_STATUSES } from '@shop/contracts';
import type { AdminOrder } from '@shop/contracts';
import { formatMoney } from '@shop/ui';
import { useLocale, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

import { useFailureReason } from './failure-reason';
import { OrderSection } from './order-section';
import { useOrderTime } from './use-order-time';

type Money = AdminOrder['total'];

/** Every payment attempt, refund and fiscal receipt of the order, oldest first. */
export function OrderMoney({ order }: { order: AdminOrder }) {
  const t = useTranslations('OrderMoney');
  const reason = useFailureReason();
  return (
    <OrderSection id="order-money" title={t('title')}>
      <MoneyList title={t('payments')} empty={t('noPayments')}>
        {order.payments.map((payment) => (
          <MoneyRow
            key={payment.id}
            name={t(`providers.${payment.provider}`)}
            status={
              payment.method === 'cod' && payment.status === 'created'
                ? t(CLOSED_ORDER_STATUSES.includes(order.status) ? 'codNeverPaid' : 'codWaiting')
                : t(`paymentStatus.${payment.status}`)
            }
            amount={payment.amount}
            at={payment.settledAt ?? payment.createdAt}
          >
            {payment.excessReason !== null && <p>{t(`excess.${payment.excessReason}`)}</p>}
            {payment.failureReason !== null && <p>{reason(payment.failureReason)}</p>}
            {payment.providerRef !== null && (
              <p className="break-all">{t('providerRef', { ref: payment.providerRef })}</p>
            )}
          </MoneyRow>
        ))}
      </MoneyList>
      {order.refunds.length > 0 && (
        <MoneyList title={t('refunds')}>
          {order.refunds.map((refund) => (
            <MoneyRow
              key={refund.id}
              name={t(`refundMethod.${refund.method}`)}
              status={
                refund.method === 'bank_transfer' && refund.status === 'pending'
                  ? t('transferWaiting')
                  : t(`refundStatus.${refund.status}`)
              }
              amount={refund.amount}
              at={refund.updatedAt}
            >
              <p>{t(`refundReason.${refund.reason}`)}</p>
              {refund.failureReason !== null && <p>{reason(refund.failureReason)}</p>}
              {refund.reference !== null && (
                <p className="break-words">{t('reference', { reference: refund.reference })}</p>
              )}
              {refund.recordedByName !== null && (
                <p>{t('recordedBy', { name: refund.recordedByName })}</p>
              )}
            </MoneyRow>
          ))}
        </MoneyList>
      )}
      {order.receipts.length > 0 && (
        <MoneyList title={t('receipts')}>
          {order.receipts.map((receipt) => (
            <MoneyRow
              key={receipt.id}
              name={t(`receiptKind.${receipt.kind}`)}
              status={
                receipt.recordedAt === null
                  ? t(`receiptStatus.${receipt.status}`)
                  : t('issuedByHand')
              }
              amount={receipt.amount}
              at={receipt.issuedAt ?? receipt.recordedAt ?? receipt.createdAt}
            >
              {receipt.status === 'failed' && receipt.failureReason !== null && (
                <p>{reason(receipt.failureReason)}</p>
              )}
              {receipt.fiscalCode !== null && (
                <p className="break-all">{t('fiscalCode', { code: receipt.fiscalCode })}</p>
              )}
              {receipt.recordedByName !== null && (
                <p>{t('recordedBy', { name: receipt.recordedByName })}</p>
              )}
              {receipt.taxUrl?.startsWith('https://') === true && (
                <p>
                  <a
                    href={receipt.taxUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-primary underline underline-offset-4"
                  >
                    {t('openReceipt')}
                  </a>
                </p>
              )}
            </MoneyRow>
          ))}
        </MoneyList>
      )}
    </OrderSection>
  );
}

interface MoneyListProps {
  title: string;
  /** Said when there is nothing to list. */
  empty?: string;
  children: ReactNode[];
}

function MoneyList({ title, empty, children }: MoneyListProps) {
  return (
    <div className="flex flex-col gap-1">
      <h3 className="font-sans text-sm font-semibold">{title}</h3>
      {children.length === 0 ? (
        <p className="text-muted-foreground">{empty}</p>
      ) : (
        <ul className="flex flex-col divide-y border-y">{children}</ul>
      )}
    </div>
  );
}

interface MoneyRowProps {
  name: string;
  status: string;
  amount: Money;
  /** The latest moment known for it. */
  at: string;
  children: ReactNode;
}

function MoneyRow({ name, status, amount, at, children }: MoneyRowProps) {
  const locale = useLocale();
  const time = useOrderTime();
  return (
    <li className="flex justify-between gap-4 py-2">
      <div className="min-w-0">
        <p className="font-medium">
          {name}: {status}
        </p>
        <div className="text-muted-foreground">{children}</div>
      </div>
      <div className="shrink-0 text-right tabular-nums">
        <p className="font-medium">{formatMoney(amount, locale)}</p>
        <time dateTime={at} className="text-muted-foreground">
          {time(at)}
        </time>
      </div>
    </li>
  );
}
