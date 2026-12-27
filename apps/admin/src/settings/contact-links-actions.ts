'use server';

import {
  CONTACT_NETWORKS,
  contactLinkTarget,
  saveContactLinksRequestSchema,
  versionSchema,
} from '@shop/contracts';
import { refresh } from 'next/cache';
import { z } from 'zod';

import { getApiClient } from '../api-client';
import { refusalFrom } from '../orders/api-refusal';
import { contactLinksRefusalOf } from './contact-links-state';
import type { ContactLinksState } from './contact-links-state';

const typedSchema = z.strictObject({
  version: versionSchema,
  rows: z
    .array(
      z.strictObject({
        network: z.enum(CONTACT_NETWORKS),
        value: z.string().trim(),
        shown: z.boolean(),
      }),
    )
    .max(CONTACT_NETWORKS.length),
});

export type TypedContactLinks = z.input<typeof typedSchema>;

/** Saves the whole list (#685): an empty row is no link. */
export async function saveContactLinks(
  _previous: ContactLinksState,
  input: TypedContactLinks,
): Promise<ContactLinksState> {
  const typed = typedSchema.safeParse(input);
  if (!typed.success) return { result: 'generic' };
  const filled = typed.data.rows.filter(({ value }) => value !== '');
  const invalid = filled
    .filter(({ network, value }) => contactLinkTarget(network, value) === undefined)
    .map(({ network }) => network);
  if (invalid.length > 0) return { result: 'invalid', invalid };
  const body = saveContactLinksRequestSchema.safeParse({
    version: typed.data.version,
    links: filled.map(({ network, value, shown }) => ({ network, value, hidden: !shown })),
  });
  if (!body.success) return { result: 'generic' };
  const client = await getApiClient();
  const refusal = await refusalFrom(() => client.PUT('/admin/contact-links', { body: body.data }));
  // Not after a refusal: with a newer version the next save would undo a colleague's change.
  if (refusal !== null) return { result: contactLinksRefusalOf(refusal) };
  refresh();
  return { result: 'done' };
}
