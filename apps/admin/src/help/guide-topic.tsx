import type { GuideArticle } from '@shop/staff-guide';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

/** One topic of the guide: its questions with their answers. */
export function GuideTopic({ article }: { article: GuideArticle }) {
  const t = useTranslations('Help');
  return (
    <div className="flex max-w-2xl flex-col gap-8">
      <div className="flex flex-col items-start gap-3">
        <Link href="/help" className="text-sm underline underline-offset-4">
          {t('back')}
        </Link>
        <h1 className="text-2xl font-semibold">{article.title}</h1>
        <Link href={article.page} className="text-sm underline underline-offset-4">
          {t('openPage')}
        </Link>
      </div>
      {article.questions.map(({ id, question, answer, steps, notes }) => (
        // Opened from the list by its `#id`: some space above, so the question is not at the edge.
        <section key={id} id={id} className="flex scroll-mt-6 md:scroll-mt-20 flex-col gap-3">
          <h2 className="text-lg font-semibold">{question}</h2>
          <p>{answer}</p>
          {steps !== undefined && (
            <ol className="flex list-decimal flex-col gap-2 pl-6">
              {steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
          )}
          {notes !== undefined && (
            <ul className="flex list-disc flex-col gap-2 pl-6">
              {notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}
