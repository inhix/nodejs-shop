import { MESSENGERS } from '@shop/contracts';
import type { ContactNetwork, StoreContactLinks } from '@shop/contracts';

type ContactLink = StoreContactLinks['links'][number];

/** Names the networks give themselves, the same in every language. */
export const NETWORK_NAMES: Readonly<Record<ContactNetwork, string>> = {
  instagram: 'Instagram',
  facebook: 'Facebook',
  tiktok: 'TikTok',
  youtube: 'YouTube',
  viber: 'Viber',
  telegram: 'Telegram',
};

interface Logo {
  readonly src: string;
  readonly width: number;
  readonly height: number;
}

/**
 * The networks' own logo files, unchanged, as their rules ask; a network without one is shown by
 * its name (docs/vendor/messengers/links.md, "Logos"). A new logo: a file in `public/networks`
 * and a line here.
 */
export const NETWORK_LOGOS: Readonly<Partial<Record<ContactNetwork, Logo>>> = {
  youtube: { src: '/networks/youtube.svg', width: 34, height: 24 },
  telegram: { src: '/networks/telegram.svg', width: 24, height: 24 },
};

export function isMessenger({ network }: ContactLink): boolean {
  return MESSENGERS.some((name) => name === network);
}

/** The link with a message already typed, where the app takes one: only Telegram documents it. */
export function withMessage({ network, url }: ContactLink, message: string): string {
  return network === 'telegram' ? `${url}?text=${encodeURIComponent(message)}` : url;
}

/** Another site opens in a new tab. An app does not: the tab would stay empty. */
export function linkTarget(url: string) {
  return url.startsWith('https:') ? { target: '_blank', rel: 'noopener' } : {};
}
