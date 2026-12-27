import { buttonVariants, cn } from '@shop/ui';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

import { ContactIcons } from './contact-icons';
import type { ContactLink } from './contact-links';
import { isMessenger, linkTarget, NETWORK_NAMES } from './networks';

/**
 * On the contacts page (#685): where to write to the shop, and where to follow it. `children`, the
 * form, comes between the two.
 */
export function ContactSection({
  links,
  children,
}: {
  links: readonly ContactLink[];
  children?: ReactNode;
}) {
  const t = useTranslations('Contact');
  const messengers = links.filter(isMessenger);
  const social = links.filter((link) => !isMessenger(link));
  return (
    <>
      {messengers.length > 0 && (
        <section aria-labelledby="write-to-us" className="flex flex-col gap-3">
          <h2 id="write-to-us" className="text-xl font-semibold">
            {t('write')}
          </h2>
          <ul className="flex flex-wrap gap-3">
            {messengers.map(({ network, url }) => (
              <li key={network}>
                <a
                  href={url}
                  {...linkTarget(url)}
                  className={cn(buttonVariants({ variant: 'outline' }), 'h-11 px-5')}
                >
                  {t('writeIn', { name: NETWORK_NAMES[network] })}
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
      {children}
      {social.length > 0 && (
        <section aria-labelledby="follow-us" className="flex flex-col gap-1">
          <h2 id="follow-us" className="text-xl font-semibold">
            {t('follow')}
          </h2>
          <ContactIcons links={social} />
        </section>
      )}
    </>
  );
}
