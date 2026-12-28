import type { BulkProductPreviewItem, BulkProductResult } from '@shop/contracts';
import { Alert, AlertDescription } from '@shop/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

interface BulkResultProps {
  items: readonly BulkProductPreviewItem[];
  results: readonly BulkProductResult[];
  undone: boolean;
}

/** How many products were saved, and which were not and why. */
export function BulkResult({ items, results, undone }: BulkResultProps) {
  const t = useTranslations('BulkProducts');
  const names = new Map(items.map(({ productId, name }) => [productId, name.uk]));
  const changed = results.filter(({ outcome }) => outcome === 'changed').length;
  const refused = results.flatMap(({ productId, outcome }) =>
    outcome === 'changed' || outcome === 'unchanged' ? [] : [{ productId, outcome }],
  );
  return (
    <>
      <Alert>
        <AlertDescription>
          {t(undone ? 'undoneCount' : 'savedCount', { count: changed })}
        </AlertDescription>
      </Alert>
      {refused.length > 0 && (
        <Alert variant="destructive">
          <AlertDescription>
            <p>{t('refused', { count: refused.length })}</p>
            <ul className="mt-2 flex flex-col gap-1">
              {refused.map(({ productId, outcome }) => (
                <li key={productId}>
                  <Link href={`/products/${productId}`} className="underline underline-offset-4">
                    {names.get(productId) ?? productId}
                  </Link>
                  : {t(`refusals.${outcome}`)}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
    </>
  );
}
