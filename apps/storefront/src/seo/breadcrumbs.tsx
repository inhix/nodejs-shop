import type { ShopLocale as Locale } from '@shop/contracts';
import { getTranslations } from 'next-intl/server';

import { getConfig } from '../config';
import { Link } from '../i18n/navigation';
import { JsonLd } from './json-ld';
import { localizedPath } from './site-urls';
import { breadcrumbList } from './structured-data';
import type { Crumb } from './structured-data';

/**
 * A page's breadcrumbs (#338): visible, from "Головна", the last one the page itself; and the
 * same trail as structured data with absolute addresses from `STOREFRONT_URL`.
 *
 * With `parentsOnly`, only the pages above are shown, each followed by "›": the page's own
 * heading comes right after, on the same line, as the route's last step (the catalog, #381).
 * `structuredData={false}` leaves the structured data out (a search is no place in the tree).
 */
export async function Breadcrumbs({
  trail,
  locale,
  parentsOnly = false,
  structuredData = true,
}: {
  trail: readonly Crumb[];
  locale: Locale;
  parentsOnly?: boolean;
  structuredData?: boolean;
}) {
  const t = await getTranslations({ locale, namespace: 'Seo' });
  const items: Crumb[] = [{ name: t('home'), path: '/' }, ...trail];
  const visible = parentsOnly ? items.slice(0, -1) : items;
  const origin = getConfig().STOREFRONT_URL;
  return (
    <nav aria-label={t('breadcrumbs')} className="text-sm text-muted-foreground">
      <ol className="flex flex-wrap items-center gap-1">
        {visible.map((item, index) => {
          const last = !parentsOnly && index === visible.length - 1;
          return (
            <li key={item.path} className="flex items-center gap-1">
              {last ? (
                <span aria-current="page" className="text-foreground">
                  {item.name}
                </span>
              ) : (
                <>
                  <Link href={item.path} className="hover:text-foreground hover:underline">
                    {item.name}
                  </Link>
                  <span aria-hidden="true">›</span>
                </>
              )}
            </li>
          );
        })}
      </ol>
      {structuredData && (
        <JsonLd
          data={breadcrumbList(
            items.map((item) => ({
              name: item.name,
              url: origin + localizedPath(item.path, locale),
            })),
          )}
        />
      )}
    </nav>
  );
}
