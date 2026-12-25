import { Alert, AlertDescription } from '@shop/ui';
import { useTranslations } from 'next-intl';

import type { SkippedLines } from './reorder';

/** Above the cart after "Купити знову" (#334): what was added, and why some lines were not. */
export function ReorderNotice({ skipped }: { skipped: readonly SkippedLines[] }) {
  const t = useTranslations('Cart');
  return (
    <Alert role="status">
      <AlertDescription>
        <p>{t('fromReorder')}</p>
        {skipped.map(({ reason, count }) => (
          <p key={reason}>{t(`reorderSkipped.${reason}`, { count })}</p>
        ))}
      </AlertDescription>
    </Alert>
  );
}
