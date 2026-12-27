import { Inject, Injectable } from '@nestjs/common';
import { CONTACT_NETWORKS, contactLinkTarget } from '@shop/contracts';
import type {
  AdminContactLinks,
  ContactNetwork,
  FieldError,
  SaveContactLinksRequest,
  StoreContactLinks,
} from '@shop/contracts';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

import { sameValue, staleVersion } from '../catalog/editing.js';
import { DRIZZLE } from '../database/database.module.js';
import type { Database, Transaction } from '../database/drizzle.js';
import { ValidationProblemException } from '../http/validation.js';
import { AuditService } from '../platform/audit/audit.service.js';
import type { AuditContext } from '../platform/audit/audit.service.js';
import { OutboxService } from '../platform/outbox/outbox.service.js';
import { settingsChanged } from './settings.events.js';
import { shopSettings } from './settings.schema.js';

const KEY = 'contact_links';

const storedLinksSchema = z.array(
  z.strictObject({
    network: z.enum(CONTACT_NETWORKS),
    value: z.string(),
    hidden: z.boolean(),
  }),
);

type StoredLinks = z.infer<typeof storedLinksSchema>;

/** What a refused value is called in the answer; the admin translates it. */
const PROBLEMS: Partial<Record<ContactNetwork, string>> = {
  telegram: 'invalid_username',
  viber: 'invalid_phone',
};

/** The shop's social media and messenger links (#685): one list, saved as a whole. */
@Injectable()
export class ContactLinksService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
  ) {}

  async forStaff(): Promise<AdminContactLinks> {
    const [row] = await this.db.select().from(shopSettings).where(eq(shopSettings.key, KEY));
    // Nothing saved yet reads like the empty list the first save starts from.
    if (row === undefined) return { links: [], version: 1 };
    return { links: storedLinksSchema.parse(row.value), version: row.version };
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
    const links = checked(request.links);
    return this.db.transaction(async (tx) => {
      const current = await lock(tx);
      if (current.version !== request.version) {
        throw staleVersion('list of links', current.version);
      }
      const before = storedLinksSchema.parse(current.value);
      if (sameValue(before, links)) return { links: before, version: current.version };
      const version = current.version + 1;
      await tx
        .update(shopSettings)
        .set({ value: links, version })
        .where(eq(shopSettings.id, current.id));
      await this.audit.record(
        {
          action: 'settings.contact_links_changed',
          entityType: 'settings',
          entityId: current.id,
          changes: { links: { from: before, to: links } },
        },
        context,
        tx,
      );
      await this.outbox.write(
        settingsChanged,
        { aggregateType: 'settings', aggregateId: current.id, payload: { key: KEY } },
        tx,
      );
      return { links, version };
    });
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

/** The row, made by the first save: two of them then wait for each other here as well. */
async function lock(tx: Transaction) {
  await tx.insert(shopSettings).values({ key: KEY, value: [] }).onConflictDoNothing();
  const [row] = await tx.select().from(shopSettings).where(eq(shopSettings.key, KEY)).for('update');
  if (row === undefined) throw new Error('The settings row is missing right after it was made');
  return row;
}
