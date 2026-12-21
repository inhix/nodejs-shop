'use client';

import { Badge, cn } from '@shop/ui';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { SECTIONS } from './sections';

/** The sidebar: one link per section, the current one marked for screen readers too. */
export function StaffNav() {
  const t = useTranslations('Shell');
  const pathname = usePathname();
  return (
    <nav aria-label={t('navLabel')}>
      <ul className="flex flex-col gap-1">
        {SECTIONS.map((section) => {
          const current =
            pathname === section.href ||
            (section.href !== '/' && pathname.startsWith(`${section.href}/`));
          return (
            <li key={section.key}>
              <Link
                href={section.href}
                aria-current={current ? 'page' : undefined}
                className={cn(
                  'flex items-center justify-between gap-2 rounded-md px-3 py-2 text-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                  current && 'bg-muted font-medium',
                  !section.ready && 'text-muted-foreground',
                )}
              >
                {t(section.key)}
                {!section.ready && <Badge variant="outline">{t('soon')}</Badge>}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
