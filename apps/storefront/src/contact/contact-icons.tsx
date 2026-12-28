import { cn } from '@shop/ui';
import { useTranslations } from 'next-intl';

import type { ContactLink } from './contact-links';
import { NETWORK_ICONS } from './network-icons';
import { linkTarget, NETWORK_NAMES } from './networks';

/** The links as a row of icons, or names where there is no icon (#685). Nothing for no links. */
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
        const icon = NETWORK_ICONS[network];
        return (
          <li key={network}>
            <a
              href={url}
              {...linkTarget(url)}
              // 44 px: large enough for a finger.
              className="flex min-h-11 min-w-11 items-center justify-center px-2 text-sm text-foreground underline-offset-4 hover:underline"
            >
              {icon === undefined ? (
                NETWORK_NAMES[network]
              ) : (
                <svg
                  role="img"
                  aria-label={NETWORK_NAMES[network]}
                  viewBox="0 0 24 24"
                  className="size-6 fill-current"
                >
                  <path d={icon} />
                </svg>
              )}
            </a>
          </li>
        );
      })}
    </ul>
  );
}
