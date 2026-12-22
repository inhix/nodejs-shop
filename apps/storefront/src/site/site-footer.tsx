import { useTranslations } from 'next-intl';

import { Link } from '../i18n/navigation';
import { LEGAL_PAGES } from '../legal/legal-text';

/** The site footer (#340): the information and legal pages, and the copyright line. */
export function SiteFooter() {
  const t = useTranslations('Footer');
  const tLegal = useTranslations('Legal');
  return (
    <footer className="border-t">
      <div className="mx-auto flex max-w-6xl flex-col gap-3 px-4 py-6 text-sm text-muted-foreground">
        <nav aria-label={tLegal('footerLabel')}>
          <ul className="flex flex-wrap gap-x-4 gap-y-1">
            {LEGAL_PAGES.map((page) => (
              <li key={page}>
                <Link href={`/${page}`} className="hover:text-foreground hover:underline">
                  {tLegal(`titles.${page}`)}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <p>{t('copyright', { year: new Date().getFullYear() })}</p>
      </div>
    </footer>
  );
}
