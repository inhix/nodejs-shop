import type { Metadata } from 'next';

import { LegalPage, legalLocale, legalMetadata } from '../../../legal/legal-page';

// The seller's details come from the settings at request time (#340): the build has none.
export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params,
}: PageProps<'/[locale]/privacy'>): Promise<Metadata> {
  return legalMetadata('privacy', legalLocale((await params).locale));
}

export default async function Page({ params }: PageProps<'/[locale]/privacy'>) {
  return <LegalPage page="privacy" locale={legalLocale((await params).locale)} />;
}
