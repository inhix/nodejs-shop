import type { LineKind } from '@shop/contracts';
import { useTranslations } from 'next-intl';

/** A cart or order line's name; a sample says it is one: "Зразок: Льон" (ADR 0034). */
export function LineName({ kind, name }: { kind: LineKind; name: string }) {
  const t = useTranslations('Cart');
  return kind === 'sample' ? t('sampleName', { name }) : name;
}
