import { Inject, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { z } from 'zod';

import { sameValue, staleVersion } from '../catalog/editing.js';
import { DRIZZLE } from '../database/database.module.js';
import type { Database, Transaction } from '../database/drizzle.js';
import { AuditService } from '../platform/audit/audit.service.js';
import type { AuditContext } from '../platform/audit/audit.service.js';
import { OutboxService } from '../platform/outbox/outbox.service.js';
import { settingsChanged } from './settings.events.js';
import { shopSettings } from './settings.schema.js';
import type { SettingKey } from './settings.schema.js';

/** One setting of the shop (ADR 0048): where it is, what it holds, and its name in the audit log. */
export interface Setting<T> {
  readonly key: SettingKey;
  readonly schema: z.ZodType<T>;
  /** What it is before the first save. */
  readonly initial: T;
  /** For the refusal of an outdated save, e.g. "list of links". */
  readonly what: string;
  readonly action: string;
  /** The changed value's name in the audit log. */
  readonly field: string;
}

export interface Versioned<T> {
  readonly value: T;
  readonly version: number;
}

/** Reads and saves a setting as a whole: with its version, the audit log and the shop's refresh. */
@Injectable()
export class SettingsStore {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
  ) {}

  async read<T>({ key, schema, initial }: Setting<T>): Promise<Versioned<T>> {
    const [row] = await this.db.select().from(shopSettings).where(eq(shopSettings.key, key));
    // Nothing saved yet reads like the row the first save starts from.
    if (row === undefined) return { value: initial, version: 1 };
    return { value: schema.parse(row.value), version: row.version };
  }

  async save<T>(
    setting: Setting<T>,
    { value, version: seen }: Versioned<T>,
    context: AuditContext,
  ): Promise<Versioned<T>> {
    return this.db.transaction(async (tx) => {
      const current = await lock(tx, setting);
      if (current.version !== seen) throw staleVersion(setting.what, current.version);
      const before = setting.schema.parse(current.value);
      if (sameValue(before, value)) return { value: before, version: current.version };
      const version = current.version + 1;
      await tx.update(shopSettings).set({ value, version }).where(eq(shopSettings.id, current.id));
      await this.audit.record(
        {
          action: setting.action,
          entityType: 'settings',
          entityId: current.id,
          changes: { [setting.field]: { from: before, to: value } },
        },
        context,
        tx,
      );
      await this.outbox.write(
        settingsChanged,
        { aggregateType: 'settings', aggregateId: current.id, payload: { key: setting.key } },
        tx,
      );
      return { value, version };
    });
  }
}

/** The row, made by the first save: two of them then wait for each other here as well. */
async function lock<T>(tx: Transaction, { key, initial }: Setting<T>) {
  await tx.insert(shopSettings).values({ key, value: initial }).onConflictDoNothing();
  const [row] = await tx.select().from(shopSettings).where(eq(shopSettings.key, key)).for('update');
  if (row === undefined) throw new Error('The settings row is missing right after it was made');
  return row;
}
