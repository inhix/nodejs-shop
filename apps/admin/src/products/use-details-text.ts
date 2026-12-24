import type { AdminProduct } from '@shop/contracts';
import { useTranslations } from 'next-intl';

/** Saved fabric details in words, to compare with what was typed. */
export function useDetailsText({ details }: AdminProduct) {
  const t = useTranslations('Fabric');
  return {
    composition: (details?.composition ?? [])
      .map(({ fibre, percent }) => `${String(percent)}% ${t(`fibre.${fibre}`)}`)
      .join(', '),
    pattern: details?.pattern == null ? '' : t(`pattern.${details.pattern}`),
    extra: (details?.extra ?? []).map(({ label, value }) => `${label.uk}: ${value.uk}`).join('\n'),
  };
}
