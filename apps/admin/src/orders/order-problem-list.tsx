import type { AdminOrder } from '@shop/contracts';
import { Alert, AlertDescription, AlertTitle } from '@shop/ui';
import { useTranslations } from 'next-intl';

import { orderProblems } from './order-problems';

/** What is wrong with the order and what to do about it; nothing when all is well. */
export function OrderProblemList({ order }: { order: AdminOrder }) {
  const t = useTranslations('OrderProblems');
  const problems = orderProblems(order);
  if (problems.length === 0) return null;
  const blocked = order.codBlocks.some((block) => block.target === 'account') ? 'account' : 'phone';
  return (
    <section aria-label={t('title')} className="flex flex-col gap-2">
      {problems.map((problem) => (
        // Part of the page from the start, not news: nothing for a screen reader to interrupt with.
        <Alert key={problem} role="note" variant="destructive">
          <AlertTitle>{t(`${problem}.title`)}</AlertTitle>
          <AlertDescription>
            {problem === 'cod_blocked'
              ? t(`cod_blocked.advice.${blocked}`)
              : t(`${problem}.advice`)}
          </AlertDescription>
        </Alert>
      ))}
    </section>
  );
}
