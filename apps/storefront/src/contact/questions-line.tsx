import { useTranslations } from 'next-intl';
import { Fragment } from 'react';

import type { ContactLink } from './contact-links';
import { isMessenger, linkTarget, NETWORK_NAMES, withMessage } from './networks';

/**
 * "Є питання? Напишіть нам у Viber або Telegram" (#685), with the product or the order already
 * named where the app allows it. Never the order's private address. Nothing without a messenger.
 */
export function QuestionsLine({
  links,
  about,
}: {
  links: readonly ContactLink[];
  about: { product: string } | { order: number };
}) {
  const t = useTranslations('Contact');
  const messengers = links.filter(isMessenger);
  if (messengers.length === 0) return null;
  const message =
    'product' in about
      ? t('aboutProduct', { name: about.product })
      : t('aboutOrder', { number: String(about.order) });
  return (
    <p className="text-sm">
      {t('questions')}{' '}
      {messengers.map((link, index) => (
        <Fragment key={link.network}>
          {index > 0 && ` ${t('or')} `}
          <a
            href={withMessage(link, message)}
            {...linkTarget(link.url)}
            className="font-medium underline underline-offset-4"
          >
            {NETWORK_NAMES[link.network]}
          </a>
        </Fragment>
      ))}
    </p>
  );
}
