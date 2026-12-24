import type { AdminDiscountCode } from '@shop/contracts';
import { useTranslations } from 'next-intl';

import { DiscountBadge } from './discount-badge';
import { useDiscountWords } from './use-discount-words';

/** How a code is doing, under its name. */
export function DiscountSummary({ code }: { code: AdminDiscountCode }) {
  const t = useTranslations('Discounts');
  const words = useDiscountWords();
  const facts = [
    words.off(code),
    words.minOrder(code),
    words.days(code),
    t('used', { uses: words.uses(code) }),
  ];
  return (
    <>
      <DiscountBadge code={code} />
      <p className="text-sm text-muted-foreground tabular-nums">
        {facts.filter((fact) => fact !== undefined).join(' · ')}
      </p>
    </>
  );
}
