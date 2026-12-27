import { z } from 'zod';

import { versionSchema } from '../catalog/admin-categories.js';

/** Where customers find the shop besides its site (#685), in the order of a new list. */
export const SOCIAL_NETWORKS = ['instagram', 'facebook', 'tiktok', 'youtube'] as const;
export const MESSENGERS = ['viber', 'telegram'] as const;
export const CONTACT_NETWORKS = [...SOCIAL_NETWORKS, ...MESSENGERS] as const;

export type SocialNetwork = (typeof SOCIAL_NETWORKS)[number];
export type Messenger = (typeof MESSENGERS)[number];
export type ContactNetwork = (typeof CONTACT_NETWORKS)[number];

const contactNetworkSchema = z.enum(CONTACT_NETWORKS).meta({ id: 'ContactNetwork' });

/** Only the network's own site, so that a mistyped or harmful address cannot be saved. */
const SITES: Readonly<Record<SocialNetwork, string>> = {
  instagram: 'instagram.com',
  facebook: 'facebook.com',
  tiktok: 'tiktok.com',
  youtube: 'youtube.com',
};

/** What is stored of a link, and where it leads. */
export interface ContactLinkTarget {
  /** A page's address, a Telegram username without `@`, or a Viber phone in E.164. */
  readonly value: string;
  readonly url: string;
}

/**
 * A link from what an administrator typed; `undefined` when it is not one of this network. The
 * admin uses it to try a link out, the API to store it (docs/vendor/messengers/links.md).
 */
export function contactLinkTarget(
  network: ContactNetwork,
  typed: string,
): ContactLinkTarget | undefined {
  if (network === 'telegram') return telegramTarget(typed.trim());
  if (network === 'viber') return viberTarget(typed);
  return pageTarget(SITES[network], typed.trim());
}

function telegramTarget(typed: string): ContactLinkTarget | undefined {
  const name = /^(?:@|(?:https:\/\/)?t\.me\/)?([a-z][a-z0-9_]{4,31})\/?$/i.exec(typed)?.[1];
  return name === undefined ? undefined : { value: name, url: `https://t.me/${name}` };
}

function viberTarget(typed: string): ContactLinkTarget | undefined {
  const digits = typed.replaceAll(/[\s()-]/g, '');
  const local = /^(?:\+?38)?(0\d{9})$/.exec(digits)?.[1];
  if (local === undefined) return undefined;
  const value = `+38${local}`;
  return { value, url: `viber://chat?number=${encodeURIComponent(value)}` };
}

function pageTarget(site: string, typed: string): ContactLinkTarget | undefined {
  // People copy "instagram.com/shop" without the beginning.
  const address = /^[a-z][a-z0-9+.-]*:/i.test(typed) ? typed : `https://${typed}`;
  if (!URL.canParse(address)) return undefined;
  const { protocol, hostname, port, username, password, pathname, searchParams } = new URL(address);
  const onSite = hostname === site || hostname === `www.${site}` || hostname === `m.${site}`;
  // The network's front page is not the shop's.
  if (protocol !== 'https:' || !onSite || port !== '' || pathname === '/') return undefined;
  if (username !== '' || password !== '') return undefined;
  // What follows `?` only tells the network who shared the link, except here.
  const id = searchParams.get('id');
  const query = pathname === '/profile.php' && id !== null ? `?id=${encodeURIComponent(id)}` : '';
  const url = `https://www.${site}${pathname}${query}`;
  return { value: url, url };
}

const typedSchema = z.string().trim().min(1).max(300);

/** The links as an administrator edits them, in the order customers see. */
export const adminContactLinksSchema = z
  .object({
    links: z.array(
      z.object({
        network: contactNetworkSchema,
        value: z.string(),
        /** Kept, but not shown to customers. */
        hidden: z.boolean(),
      }),
    ),
    version: versionSchema,
  })
  .meta({ id: 'AdminContactLinks' });

export type AdminContactLinks = z.infer<typeof adminContactLinksSchema>;

/** The whole list, so that one save adds, changes, orders and removes. */
export const saveContactLinksRequestSchema = z
  .strictObject({
    version: versionSchema,
    links: z
      .array(
        z.strictObject({ network: contactNetworkSchema, value: typedSchema, hidden: z.boolean() }),
      )
      .max(CONTACT_NETWORKS.length)
      .refine((links) => new Set(links.map(({ network }) => network)).size === links.length, {
        message: 'Each network once.',
      }),
  })
  .meta({ id: 'SaveContactLinksRequest' });

export type SaveContactLinksRequest = z.infer<typeof saveContactLinksRequestSchema>;

/** The links customers see, in order. */
export const storeContactLinksSchema = z
  .object({
    links: z.array(
      z.object({
        network: contactNetworkSchema,
        /** `https:`, or `viber:` for the app. */
        url: z.url({ protocol: /^(?:https|viber)$/ }),
      }),
    ),
  })
  .meta({ id: 'StoreContactLinks' });

export type StoreContactLinks = z.infer<typeof storeContactLinksSchema>;
