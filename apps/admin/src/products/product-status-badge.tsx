import type { ProductStatus } from '@shop/contracts';
import { Badge } from '@shop/ui';
import { useTranslations } from 'next-intl';

/** A product's status in staff's words; filled while customers cannot see it. */
export function ProductStatusBadge({ status }: { status: ProductStatus }) {
  const t = useTranslations('ProductStatus');
  return <Badge variant={status === 'active' ? 'outline' : 'secondary'}>{t(status)}</Badge>;
}
