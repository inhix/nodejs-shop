import { cn } from '@shop/ui';
import Image from 'next/image';
import { useTranslations } from 'next-intl';

import type { ContactLink } from './contact-links';
import { linkTarget, NETWORK_LOGOS, NETWORK_NAMES } from './networks';

/** The links as a row of logos, or names where there is no logo (#685). Nothing for no links. */
export function ContactIcons({
  links,
  className,
}: {
  links: readonly ContactLink[];
  className?: string;
}) {
  const t = useTranslations('Contact');
  if (links.length === 0) return null;
  return (
    <ul
      aria-label={t('iconsLabel')}
      className={cn('-mx-2 flex flex-wrap items-center gap-x-1', className)}
    >
      {links.map(({ network, url }) => {
        const logo = NETWORK_LOGOS[network];
        return (
          <li key={network}>
            <a
              href={url}
              {...linkTarget(url)}
              // 44 px: large enough for a finger.
              className="flex min-h-11 min-w-11 items-center justify-center px-2 text-sm text-foreground underline-offset-4 hover:underline"
            >
              {logo === undefined ? (
                NETWORK_NAMES[network]
              ) : (
                <Image {...logo} alt={NETWORK_NAMES[network]} unoptimized />
              )}
            </a>
          </li>
        );
      })}
    </ul>
  );
}
