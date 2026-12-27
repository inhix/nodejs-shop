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
}: {
  shopName: string;
  contactLinks: readonly ContactLink[];
}) {
  const t = useTranslations('Footer');
  const tLegal = useTranslations('Legal');
  return (
    <footer className="bg-muted">
      <div className="mx-auto flex max-w-310 flex-col gap-4 px-4 py-8 md:px-8 text-sm text-muted-foreground lg:flex-row lg:items-start lg:justify-between">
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
        {/* As tall as a finger, but on the line of the texts beside them. */}
        <ContactIcons links={contactLinks} className="lg:-my-3 lg:shrink-0 lg:flex-nowrap" />
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <LanguageSwitcher />
          <p>{t('copyright', { year: new Date().getFullYear(), shop: shopName })}</p>
        </div>
      </div>
    </footer>
  );
}
