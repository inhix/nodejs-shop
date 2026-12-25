import { useTranslations } from 'next-intl';

/** The codes the shop writes itself (payments, refunds, fiscal receipts). */
export const OWN_REASONS = [
  'replaced',
  'order_cancelled',
  'switched_to_cod',
  'order_paid',
  'provider_unavailable',
  'no_invoice',
  'refused',
  'returned_to_card',
  'from_future_income',
  'total_mismatch',
  'sale_receipt_failed',
  'sale_receipt_by_hand',
  'cod_receipt_error',
  'cod_cancelled',
] as const;

type OwnReason = (typeof OWN_REASONS)[number];

const isOwn = (code: string): code is OwnReason => OWN_REASONS.some((own) => own === code);

/**
 * Why a payment, refund or receipt failed: in words when the code is the shop's own, else the
 * provider's code as it is, so staff can look it up.
 */
export function useFailureReason(): (code: string) => string {
  const t = useTranslations('OrderMoney');
  return (code) => (isOwn(code) ? t(`reasons.${code}`) : t('providerCode', { code }));
}
