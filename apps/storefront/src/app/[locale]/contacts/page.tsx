import type { Metadata } from 'next';

import { getContactLinks } from '../../../contact/contact-links';
import { ContactSection } from '../../../contact/contact-section';
import { MessageForm } from '../../../contact/message-form';
import { LegalPage, legalLocale, legalMetadata } from '../../../legal/legal-page';

// The seller's details come from the settings at request time (#340): the build has none.
export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params,
}: PageProps<'/[locale]/contacts'>): Promise<Metadata> {
  return legalMetadata('contacts', legalLocale((await params).locale));
}

export default async function Page({ params }: PageProps<'/[locale]/contacts'>) {
  return (
    <div className="flex flex-col gap-8">
      <LegalPage page="contacts" locale={legalLocale((await params).locale)} />
      <ContactSection links={await getContactLinks()}>
        <MessageForm />
      </ContactSection>
    </div>
  );
}
