import { Inject, Injectable } from '@nestjs/common';
import type {
  CreateDetailsTemplateRequest,
  DetailsTemplate,
  DetailsTemplateList,
  UpdateDetailsTemplateRequest,
} from '@shop/contracts';
import { asc, eq } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database, Transaction } from '../database/drizzle.js';
import { isUniqueViolation } from '../database/errors.js';
import { AuditService } from '../platform/audit/audit.service.js';
import type { AuditContext } from '../platform/audit/audit.service.js';
import { detailsTemplates } from './catalog.schema.js';
import { changedFields, conflict, notFound, staleVersion } from './editing.js';

type TemplateRow = typeof detailsTemplates.$inferSelect;

function toTemplate({ createdAt, updatedAt, ...row }: TemplateRow): DetailsTemplate {
  return { ...row, createdAt: createdAt.toISOString(), updatedAt: updatedAt.toISOString() };
}

/**
 * Templates for product details (#719): names of extra rows for staff's forms. Products never refer to
 * one, so it is changed and deleted freely, and nothing in the shop has to be refreshed.
 */
@Injectable()
export class DetailsTemplatesService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async list(): Promise<DetailsTemplateList> {
    const rows = await this.db
      .select()
      .from(detailsTemplates)
      .orderBy(asc(detailsTemplates.name), asc(detailsTemplates.id));
    return { items: rows.map(toTemplate) };
  }

  async create(
    request: CreateDetailsTemplateRequest,
    context: AuditContext,
  ): Promise<DetailsTemplate> {
    return this.write(async (tx) => {
      const [row] = await tx.insert(detailsTemplates).values(request).returning();
      if (row === undefined) throw new Error('Details template insert returned no row');
      await this.audit.record(
        {
          action: 'details_template.created',
          entityType: 'details_template',
          entityId: row.id,
          changes: {
            name: { from: null, to: row.name },
            fields: { from: null, to: row.fields },
          },
        },
        context,
        tx,
      );
      return toTemplate(row);
    });
  }

  async update(
    id: string,
    request: UpdateDetailsTemplateRequest,
    context: AuditContext,
  ): Promise<DetailsTemplate> {
    return this.write(async (tx) => {
      const current = await lock(tx, id, request.version);
      const changes = changedFields(current, request);
      if (Object.keys(changes).length === 0) return toTemplate(current);
      const [row] = await tx
        .update(detailsTemplates)
        .set({ name: request.name, fields: request.fields, version: current.version + 1 })
        .where(eq(detailsTemplates.id, id))
        .returning();
      if (row === undefined) throw notFound('details template');
      await this.audit.record(
        {
          action: 'details_template.updated',
          entityType: 'details_template',
          entityId: id,
          changes,
        },
        context,
        tx,
      );
      return toTemplate(row);
    });
  }

  async remove(id: string, version: number, context: AuditContext): Promise<void> {
    await this.write(async (tx) => {
      const { name, fields } = await lock(tx, id, version);
      await tx.delete(detailsTemplates).where(eq(detailsTemplates.id, id));
      await this.audit.record(
        {
          action: 'details_template.deleted',
          entityType: 'details_template',
          entityId: id,
          // The row is gone: what it was is only here.
          changes: { name: { from: name, to: null }, fields: { from: fields, to: null } },
        },
        context,
        tx,
      );
    });
  }

  private async write<T>(work: (tx: Transaction) => Promise<T>): Promise<T> {
    try {
      return await this.db.transaction(work);
    } catch (error) {
      if (isUniqueViolation(error, 'details_templates_name_unique')) {
        throw conflict('details_template_taken', 'A template with this name already exists.');
      }
      throw error;
    }
  }
}

async function lock(tx: Transaction, id: string, version: number): Promise<TemplateRow> {
  const [row] = await tx
    .select()
    .from(detailsTemplates)
    .where(eq(detailsTemplates.id, id))
    .for('update');
  if (row === undefined) throw notFound('details template');
  if (row.version !== version) throw staleVersion('details template', row.version);
  return row;
}
