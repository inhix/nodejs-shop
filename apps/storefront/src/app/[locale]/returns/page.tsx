import type { Metadata } from 'next';

import { LegalPage, legalLocale, legalMetadata } from '../../../legal/legal-page';

// The seller's details come from the settings at request time (#340): the build has none.
export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params,
}: PageProps<'/[locale]/returns'>): Promise<Metadata> {
  return legalMetadata('returns', legalLocale((await params).locale));
}

export default async function Page({ params }: PageProps<'/[locale]/returns'>) {
  return <LegalPage page="returns" locale={legalLocale((await params).locale)} />;
}
