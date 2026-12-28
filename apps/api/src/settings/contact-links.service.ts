import { Inject, Injectable } from '@nestjs/common';
import { CONTACT_NETWORKS, contactLinkTarget } from '@shop/contracts';
import type {
  AdminContactLinks,
  ContactNetwork,
  FieldError,
  SaveContactLinksRequest,
  StoreContactLinks,
} from '@shop/contracts';
import { z } from 'zod';

import { ValidationProblemException } from '../http/validation.js';
import type { AuditContext } from '../platform/audit/audit.service.js';
import { SettingsStore } from './settings-store.js';
import type { Setting } from './settings-store.js';

const storedLinksSchema = z.array(
  z.strictObject({
    network: z.enum(CONTACT_NETWORKS),
    value: z.string(),
    hidden: z.boolean(),
  }),
);

type StoredLinks = z.infer<typeof storedLinksSchema>;

const CONTACT_LINKS: Setting<StoredLinks> = {
  key: 'contact_links',
  schema: storedLinksSchema,
  initial: [],
  what: 'list of links',
  action: 'settings.contact_links_changed',
  field: 'links',
};

/** What a refused value is called in the answer; the admin translates it. */
const PROBLEMS: Partial<Record<ContactNetwork, string>> = {
  telegram: 'invalid_username',
  viber: 'invalid_phone',
};

/** The shop's social media and messenger links (#685): one list, saved as a whole. */
@Injectable()
export class ContactLinksService {
  constructor(@Inject(SettingsStore) private readonly store: SettingsStore) {}

  async forStaff(): Promise<AdminContactLinks> {
    const { value, version } = await this.store.read(CONTACT_LINKS);
    return { links: value, version };
  }

  async forCustomers(): Promise<StoreContactLinks> {
    const { links } = await this.forStaff();
    return {
      links: links.flatMap(({ network, value, hidden }) => {
        const target = hidden ? undefined : contactLinkTarget(network, value);
        return target === undefined ? [] : [{ network, url: target.url }];
      }),
    };
  }

  async save(request: SaveContactLinksRequest, context: AuditContext): Promise<AdminContactLinks> {
    const value = checked(request.links);
    const saved = await this.store.save(
      CONTACT_LINKS,
      { value, version: request.version },
      context,
    );
    return { links: saved.value, version: saved.version };
  }
}

/** Each link as it is stored, or 400 naming every one that is not of its network. */
function checked(typed: SaveContactLinksRequest['links']): StoredLinks {
  const links: StoredLinks = [];
  const errors: FieldError[] = [];
  for (const [index, { network, value, hidden }] of typed.entries()) {
    const target = contactLinkTarget(network, value);
    if (target !== undefined) links.push({ network, value: target.value, hidden });
    else {
      errors.push({
        in: 'body',
        pointer: `/links/${String(index)}/value`,
        code: PROBLEMS[network] ?? 'invalid_link',
        detail: `Not a ${network} account.`,
      });
    }
  }
  if (errors.length > 0) throw new ValidationProblemException(errors);
  return links;
}
