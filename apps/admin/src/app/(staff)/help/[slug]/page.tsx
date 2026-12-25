import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { guideFor } from '../../../../help/guide';
import { GuideTopic } from '../../../../help/guide-topic';
import { requireStaff } from '../../../../staff/current-staff';

async function topicOf({ params }: PageProps<'/help/[slug]'>) {
  const user = await requireStaff();
  // Without an answer about who this is, the layout shows its own message.
  if (user === null) return null;
  const { slug } = await params;
  return guideFor(user.role).find((article) => article.slug === slug) ?? notFound();
}

export async function generateMetadata(props: PageProps<'/help/[slug]'>): Promise<Metadata> {
  return { title: (await topicOf(props))?.title };
}

/** One topic of the guide (#550). */
export default async function HelpTopicPage(props: PageProps<'/help/[slug]'>) {
  const article = await topicOf(props);
  return article === null ? null : <GuideTopic article={article} />;
}
