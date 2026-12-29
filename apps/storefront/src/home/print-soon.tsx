import type { HomeText, Locale } from '@shop/contracts';
import { useTranslations } from 'next-intl';

const STEPS = ['file', 'fabric', 'length'] as const;

/**
 * "Друк на тканині" before the feature exists (#346 decision 8): what it will be, marked
 * "Скоро", with no upload button. The hero's second button scrolls here (`#print`).
 */
export function PrintSoon({
  text,
  lang,
}: {
  text: HomeText['print'];
  /** The language of `text`, where it is not the page's. */
  lang: Locale | undefined;
}) {
  const t = useTranslations('Home.print');
  return (
    <section
      id="print"
      aria-labelledby="home-print"
      className="flex scroll-mt-[calc(var(--header-height,4.5rem)+1.5rem)] flex-col gap-4 border-t border-foreground pt-10"
    >
      <div className="flex flex-wrap items-center gap-3">
        <h2
          id="home-print"
          lang={lang}
          className="text-[1.75rem] font-semibold max-md:text-[1.375rem]"
        >
          {text.title}
        </h2>
        <span className="bg-secondary px-2 py-0.5 text-sm font-semibold">{t('soon')}</span>
      </div>
      <p lang={lang} className="text-muted-foreground">
        {text.text}
      </p>
      <ol lang={lang} className="grid gap-4 md:grid-cols-3">
        {STEPS.map((step, index) => (
          <li key={step} className="flex flex-col gap-2 border p-5">
            <span className="font-mono text-sm text-primary">
              {String(index + 1).padStart(2, '0')}
            </span>
            <span className="font-semibold">{text.steps[step].title}</span>
            <span className="text-sm text-muted-foreground">{text.steps[step].text}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
