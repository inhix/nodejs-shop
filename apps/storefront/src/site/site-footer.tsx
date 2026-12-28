import type { Locale } from 'next-intl';
import { useTranslations } from 'next-intl';

import { ContactIcons } from '../contact/contact-icons';
import type { ContactLink } from '../contact/contact-links';
import { Link } from '../i18n/navigation';
import { LEGAL_PAGES } from '../legal/legal-text';
import { LanguageSwitcher } from './language-switcher';

/**
 * The site footer (#340), on E1's cream (#349): the information and legal pages, the shop's social
 * media and messengers (#685), the language (decision 3) and the copyright line.
 */
export function SiteFooter({
  shopName,
  contactLinks,
  languages,
}: {
  shopName: string;
  contactLinks: readonly ContactLink[];
  languages: readonly Locale[];
}) {
  const t = useTranslations('Footer');
  const tLegal = useTranslations('Legal');
  return (
    <footer className="bg-muted">
      <div className="mx-auto max-w-310 px-4 py-8 text-sm text-muted-foreground md:px-8">
        {/* Side by side only where the links fit in one line beside six icons, in both languages. */}
        <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
          <nav aria-label={tLegal('footerLabel')}>
            <ul className="flex flex-wrap gap-x-5 gap-y-2">
              {LEGAL_PAGES.map((page) => (
                <li key={page}>
                  <Link
                    href={`/${page}`}
                    className="underline underline-offset-4 hover:text-foreground"
                  >
                    {tLegal(`titles.${page}`)}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          <ContactIcons links={contactLinks} className="xl:shrink-0 xl:flex-nowrap" />
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t pt-4">
          <LanguageSwitcher languages={languages} />
          <p>{t('copyright', { year: new Date().getFullYear(), shop: shopName })}</p>
        </div>
      </div>
    </footer>
  );
}
