import { Alert, AlertDescription } from '@shop/ui';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { loadTemplates } from '../../../../products/load-templates';
import { ProductFrame } from '../../../../products/product-frame';
import { TemplateList } from '../../../../products/template-list';
import { requireStaff } from '../../../../staff/current-staff';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('Templates');
  return { title: t('title') };
}

/** The templates for product details (#719). */
export default async function TemplatesPage() {
  await requireStaff();
  const t = await getTranslations('Templates');
  const loaded = await loadTemplates();
  return (
    <ProductFrame title={t('title')}>
      <p className="-mt-4 text-sm text-muted-foreground">{t('about')}</p>
      {loaded.ok ? (
        <TemplateList templates={loaded.data.items} />
      ) : (
        <Alert variant="destructive">
          <AlertDescription>{t('unavailable')}</AlertDescription>
        </Alert>
      )}
    </ProductFrame>
  );
}
