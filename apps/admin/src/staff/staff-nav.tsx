'use client';

import type { Role } from '@shop/contracts';
import { cn } from '@shop/ui';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { sectionsFor } from './sections';

/** The sidebar: one link per section, the current one marked for screen readers too. */
export function StaffNav({ role }: { role: Role }) {
  const t = useTranslations('Shell');
  const pathname = usePathname();
  return (
    <nav aria-label={t('navLabel')}>
      <ul className="flex flex-col gap-1">
        {sectionsFor(role).map((section) => {
          const current =
            pathname === section.href ||
            (section.href !== '/' && pathname.startsWith(`${section.href}/`));
          return (
            <li key={section.key}>
              <Link
                href={section.href}
                aria-current={current ? 'page' : undefined}
                className={cn(
                  'block rounded-md px-3 py-2 text-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                  current && 'bg-muted font-medium',
                )}
              >
                {t(section.key)}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
