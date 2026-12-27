import { CONTACT_NETWORKS, MESSENGERS, SOCIAL_NETWORKS } from '@shop/contracts';
import type { AdminContactLinks, ContactNetwork } from '@shop/contracts';

/** The API's refusals an administrator can do something about; any other is `generic`. */
const REFUSALS = ['stale_version', 'forbidden', 'unavailable'] as const;

export type ContactLinksRefusal = (typeof REFUSALS)[number] | 'generic';

export function contactLinksRefusalOf(code: string): ContactLinksRefusal {
  return REFUSALS.find((known) => known === code) ?? 'generic';
}

/** What the last save came to: message keys, translated by the page. */
export interface ContactLinksState {
  readonly result?: 'done' | 'invalid' | ContactLinksRefusal;
  /** The networks whose value is not an account there; nothing was sent. */
  readonly invalid?: readonly ContactNetwork[];
}

/** One network on the page. An empty value: the shop has no link there. */
export interface ContactRow {
  readonly network: ContactNetwork;
  readonly value: string;
  readonly shown: boolean;
}

export const CONTACT_GROUPS = [
  { key: 'social', networks: SOCIAL_NETWORKS },
  { key: 'messengers', networks: MESSENGERS },
] as const;

/** Every network: those with a link in their saved order, then the rest. */
export function rowsOf({ links }: AdminContactLinks): ContactRow[] {
  const rest = CONTACT_NETWORKS.filter((name) => links.every(({ network }) => network !== name));
  return [
    ...links.map(({ network, value, hidden }) => ({ network, value, shown: !hidden })),
    ...rest.map((network) => ({ network, value: '', shown: true })),
  ];
}

/** Moves a network one place among those of its own group. */
export function moved(
  rows: readonly ContactRow[],
  network: ContactNetwork,
  by: 1 | -1,
): readonly ContactRow[] {
  const group = CONTACT_GROUPS.find(({ networks }) => networks.some((name) => name === network));
  const peers = rows.filter((row) => group?.networks.some((name) => name === row.network));
  const row = peers.find((peer) => peer.network === network);
  const other = row && peers[peers.indexOf(row) + by];
  if (row === undefined || other === undefined) return rows;
  return rows.map((current) => (current === row ? other : current === other ? row : current));
}
