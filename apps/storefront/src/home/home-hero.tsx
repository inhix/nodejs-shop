import type { HomeText, Locale, ProductSummary } from '@shop/contracts';
import { buttonVariants, cn } from '@shop/ui';
import { useTranslations } from 'next-intl';

import { Link } from '../i18n/navigation';
import { FIRST_PHOTOS } from '../images/first-photos';
import { CaptionCard } from './caption-card';

/** What buying fabric here is like (#344, #388), and where each fact leads. */
const HERO_FACTS = [
  ['cut', '/catalog'],
  ['sample', '/catalog'],
  ['delivery', '/delivery-payment'],
] as const;

const bigButton = 'h-12 px-5 text-[0.9375rem]';

/**
 * The home page's hero in E1 (#353):
 * - from 1280 px the text, buttons and facts on the left, the newest products (3 × 2) beside;
 * - 1024–1279 px stacked: the headline, then the intro and buttons beside the facts, then the
 *   newest products in one row of six;
 * - 768–1023 px the same with the facts under the buttons;
 * - phones: the headline, one full-width button and a link, the newest products as a sideways
 *   strip, and the facts as a compact strip of three. The two wrappers become `contents` there,
 *   so their children can be ordered as one column.
 */
export function HomeHero({
  newest,
  text,
  lang,
  printing,
}: {
  newest: ProductSummary[];
  /** What an administrator may edit (#734). */
  text: HomeText;
  /** The language of `text`, where it is not the page's. */
  lang: Locale | undefined;
  /** Without the part about printing nothing leads there. */
  printing: boolean;
}) {
  const t = useTranslations('Home');
  return (
    <section className="flex flex-col gap-10 max-md:gap-4 xl:flex-row xl:gap-12">
      <div className="flex flex-col gap-4 max-md:contents xl:flex-1">
        <p
          lang={lang}
          className="font-mono text-[0.8125rem] tracking-wide text-label uppercase max-md:order-1"
        >
          {text.label}
        </p>
        <h1
          lang={lang}
          className="text-5xl leading-[1.08] font-semibold max-md:order-2 max-md:text-[1.75rem]"
        >
          {text.title}
        </h1>
        <div className="flex flex-col gap-4 max-md:contents lg:max-xl:flex-row lg:max-xl:items-start lg:max-xl:gap-10 xl:flex-1">
          <div className="flex flex-col gap-4 max-md:order-3 max-md:gap-3 lg:max-xl:flex-1">
            <p
              lang={lang}
              className="max-w-[34rem] text-lg leading-relaxed md:max-lg:max-w-none text-muted-foreground max-md:text-[0.9375rem]"
            >
              {text.intro}
            </p>
            <div className="flex flex-wrap gap-3 max-md:flex-col max-md:items-stretch">
              <Link href="/catalog" className={buttonVariants({ className: bigButton })}>
                {t('choose')}
              </Link>
              {printing && (
                <a
                  href="#print"
                  className={cn(
                    buttonVariants({ variant: 'outline', className: bigButton }),
                    'max-md:h-auto max-md:border-0 max-md:p-0 max-md:underline max-md:underline-offset-4',
                  )}
                >
                  {t('printSoon')}
                </a>
              )}
            </div>
          </div>
          <ul
            aria-label={t('heroFactsLabel')}
            className="border-t border-foreground max-md:order-5 max-md:grid max-md:grid-cols-3 max-md:gap-x-2.5 max-md:border-y max-md:border-t-border lg:max-xl:flex-1 xl:mt-auto"
          >
            {HERO_FACTS.map(([fact, href]) => (
              <li
                key={fact}
                lang={lang}
                className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b py-3 max-md:block max-md:border-0 max-md:py-2.5"
              >
                <Link
                  href={href}
                  className="text-[0.9375rem] font-semibold underline-offset-4 hover:underline max-md:hidden"
                >
                  {text.facts[fact].title}
                </Link>
                <span className="text-sm text-muted-foreground max-md:hidden">
                  {text.facts[fact].text}
                </span>
                <Link href={href} className="flex flex-col gap-0.5 md:hidden">
                  <span className="text-sm leading-tight font-semibold whitespace-nowrap">
                    {text.facts[fact].short}
                  </span>
                  <span className="text-xs leading-tight text-muted-foreground">
                    {text.facts[fact].shortText}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      </div>
      {newest.length > 0 && (
        <section
          aria-labelledby="home-newest"
          className="flex min-w-0 flex-col gap-3 max-md:order-4 max-md:mt-2 xl:w-[30rem] xl:shrink-0"
        >
          <div className="flex items-baseline justify-between gap-3">
            <h2
              id="home-newest"
              className="font-mono text-[0.8125rem] font-medium tracking-wide text-muted-foreground uppercase"
            >
              {t('newest')}
            </h2>
            <Link
              href={{ pathname: '/catalog', query: { sort: 'newest' } }}
              className="text-sm font-semibold underline underline-offset-4"
            >
              {t('allNewest')}
            </Link>
          </div>
          <ul className="grid grid-cols-6 gap-x-3.5 gap-y-4 max-md:auto-cols-[40%] max-md:grid-flow-col max-md:grid-cols-none max-md:overflow-x-auto max-md:pb-1.5 xl:grid-cols-3">
            {newest.map((product, index) => (
              <li key={product.id} className="min-w-0">
                <CaptionCard product={product} eager={index < FIRST_PHOTOS} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </section>
  );
}
