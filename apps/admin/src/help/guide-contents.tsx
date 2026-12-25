import type { GuideArticle } from '@shop/staff-guide';
import Link from 'next/link';

/** Every question of the guide by topic, each a link to its answer. */
export function GuideContents({ guide }: { guide: readonly GuideArticle[] }) {
  return (
    <div className="grid gap-8 md:grid-cols-2">
      {guide.map(({ slug, title, questions }) => (
        <section key={slug} aria-labelledby={slug} className="flex flex-col gap-2">
          <h2 id={slug} className="text-lg font-semibold">
            {title}
          </h2>
          <ul className="flex flex-col">
            {questions.map(({ id, question }) => (
              <li key={id}>
                <Link
                  href={`/help/${slug}#${id}`}
                  className="block py-1.5 text-sm underline-offset-4 hover:underline"
                >
                  {question}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
