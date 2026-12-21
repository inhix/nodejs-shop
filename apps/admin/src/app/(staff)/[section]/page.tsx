import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';

import { upcomingSection } from '../../../staff/sections';
import { requireStaff } from '../../../staff/current-staff';

export async function generateMetadata({ params }: PageProps<'/[section]'>): Promise<Metadata> {
  const section = upcomingSection((await params).section);
  if (section === undefined) return {};
  const t = await getTranslations('Shell');
  return { title: t(section.key) };
}

/** A sidebar section whose page comes in a later step (`staff/sections.ts`); any other path is a 404. */
export default async function UpcomingSectionPage({ params }: PageProps<'/[section]'>) {
  await requireStaff();
  const section = upcomingSection((await params).section);
  if (section === undefined) notFound();
  const t = await getTranslations('Shell');
  return (
    <div className="flex max-w-xl flex-col gap-2">
      <h1 className="text-2xl font-semibold">{t(section.key)}</h1>
      <p className="text-muted-foreground">{t('soonDescription')}</p>
    </div>
  );
}
