import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { MAX_CATEGORY_DEPTH } from '@shop/contracts';
import type {
  AdminCategory,
  AdminCategoryList,
  CreateCategoryRequest,
  UpdateCategoryRequest,
} from '@shop/contracts';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';

import { DRIZZLE } from '../database/database.module.js';
import type { Database, Transaction } from '../database/drizzle.js';
import { isUniqueViolation } from '../database/errors.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { ValidationProblemException } from '../http/validation.js';
import { AuditService } from '../platform/audit/audit.service.js';
import type { AuditContext } from '../platform/audit/audit.service.js';
import { categories, products } from './catalog.schema.js';
import { categoryMoveRefusal } from './category-tree.js';
import { SerialQueue } from '../database/serial-queue.js';
import { slugify } from './slug.js';

const COLUMNS = {
  id: categories.id,
  parentId: categories.parentId,
  slug: categories.slug,
  name: categories.name,
  sortOrder: categories.sortOrder,
  version: categories.version,
  createdAt: categories.createdAt,
  updatedAt: categories.updatedAt,
};

type CategoryRow = Omit<AdminCategory, 'createdAt' | 'updatedAt'> & {
  createdAt: Date;
  updatedAt: Date;
};

function toAdminCategory(row: CategoryRow): AdminCategory {
  return { ...row, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() };
}

function conflict(code: string, detail: string, extensions?: Record<string, unknown>) {
  return new ProblemException(HttpStatus.CONFLICT, { code, detail, extensions });
}

function notFound(): ProblemException {
  return new ProblemException(HttpStatus.NOT_FOUND, { detail: 'No such category.' });
}

function unknownParent(): ValidationProblemException {
  return new ValidationProblemException([
    { in: 'body', pointer: '/parentId', code: 'unknown_category', detail: 'No such category.' },
  ]);
}

/** A row's `{ n: ... }` from a raw query, checked. */
const countRowSchema = z.object({ n: z.coerce.number().int() });
const subtreeRowSchema = z.object({ id: z.uuid(), level: z.coerce.number().int() });

/**
 * Staff management of the category tree (#72). Tree writes run one at a time, so two
 * concurrent moves cannot together create a cycle or exceed the depth that neither would
 * alone; tree edits are rare, so serializing them costs nothing noticeable. Two layers:
 *
 * - `treeWrites` queues them inside this instance *before* a transaction opens, so a waiting
 *   edit holds no database connection and a burst of edits cannot drain the pool.
 * - `lockTree()` takes a transaction-scoped advisory lock, serializing them across instances;
 *   at most one connection per instance can be waiting on it.
 */
@Injectable()
export class AdminCategoriesService {
  private readonly treeWrites = new SerialQueue();

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  /** A tree write: queued in this instance, then locked across instances. */
  private writeTree<T>(work: (tx: Transaction) => Promise<T>): Promise<T> {
    return this.treeWrites.run(() =>
      this.db.transaction(async (tx) => {
        await lockTree(tx);
        return work(tx);
      }),
    );
  }

  async list(): Promise<AdminCategoryList> {
    const rows = await this.db
      .select(COLUMNS)
      .from(categories)
      .where(isNull(categories.deletedAt))
      .orderBy(asc(categories.sortOrder), asc(categories.id));
    return { items: rows.map(toAdminCategory) };
  }

  async create(request: CreateCategoryRequest, context: AuditContext): Promise<AdminCategory> {
    const slug = request.slug ?? slugify(request.name.uk);
    if (slug === '') {
      throw new ValidationProblemException([
        {
          in: 'body',
          pointer: '/slug',
          code: 'slug_required',
          detail: 'The name has no letters or digits to build a slug from; give a slug.',
        },
      ]);
    }
    return this.writeTree(async (tx) => {
      if (request.parentId !== null) {
        if (!(await isActive(tx, request.parentId))) throw unknownParent();
        if ((await depthOf(tx, request.parentId)) + 1 > MAX_CATEGORY_DEPTH) throw tooDeep();
      }
      const row = await insertOrSlugTaken(tx, {
        parentId: request.parentId,
        slug,
        name: request.name,
        sortOrder: request.sortOrder,
      });
      await this.audit.record(
        {
          action: 'category.created',
          entityType: 'category',
          entityId: row.id,
          changes: {
            name: { from: null, to: row.name },
            slug: { from: null, to: row.slug },
            parentId: { from: null, to: row.parentId },
          },
        },
        context,
        tx,
      );
      return toAdminCategory(row);
    });
  }

  async update(
    id: string,
    request: UpdateCategoryRequest,
    context: AuditContext,
  ): Promise<AdminCategory> {
    return this.writeTree(async (tx) => {
      const current = await lockActive(tx, id);
      if (current.version !== request.version) throw stale(current.version);

      // Only fields that are sent and differ count; an edit that changes nothing is a no-op.
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      const track = (field: string, before: unknown, after: unknown) => {
        if (after !== undefined && !sameValue(before, after)) {
          changes[field] = { from: before, to: after };
        }
      };
      track('name', current.name, request.name);
      track('slug', current.slug, request.slug);
      track('parentId', current.parentId, request.parentId);
      track('sortOrder', current.sortOrder, request.sortOrder);
      if (Object.keys(changes).length === 0) return toAdminCategory(current);

      if (request.parentId !== undefined && 'parentId' in changes) {
        if (request.parentId !== null && !(await isActive(tx, request.parentId))) {
          throw unknownParent();
        }
        const subtree = await subtreeOf(tx, id);
        const refusal = categoryMoveRefusal({
          ...subtree,
          newParentId: request.parentId,
          newParentDepth: request.parentId === null ? 0 : await depthOf(tx, request.parentId),
        });
        if (refusal === 'category_cycle') {
          throw conflict(refusal, 'A category cannot go under itself or its own subcategories.');
        }
        if (refusal === 'category_too_deep') throw tooDeep();
      }

      const updated = await updateOrSlugTaken(tx, id, {
        ...(request.name !== undefined && { name: request.name }),
        ...(request.slug !== undefined && { slug: request.slug }),
        ...(request.parentId !== undefined && { parentId: request.parentId }),
        ...(request.sortOrder !== undefined && { sortOrder: request.sortOrder }),
        version: current.version + 1,
      });
      await this.audit.record(
        {
          action: 'category.updated',
          entityType: 'category',
          entityId: id,
          changes,
        },
        context,
        tx,
      );
      return toAdminCategory(updated);
    });
  }

  /** Soft delete. Its slug stays taken, like every catalog slug (catalog.schema.ts). */
  async remove(id: string, version: number, context: AuditContext): Promise<void> {
    await this.writeTree(async (tx) => {
      const current = await lockActive(tx, id);
      if (current.version !== version) throw stale(current.version);
      if (await hasContents(tx, id)) {
        throw conflict(
          'category_not_empty',
          'Move or delete its subcategories and products first.',
        );
      }
      await tx
        .update(categories)
        .set({ deletedAt: new Date(), version: current.version + 1 })
        .where(eq(categories.id, id));
      await this.audit.record(
        { action: 'category.deleted', entityType: 'category', entityId: id },
        context,
        tx,
      );
    });
  }
}

/** Equal values, ignoring object key order (jsonb stores `{ uk, en }` in its own order). */
export function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

function canonical(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(canonical);
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, entry]) => [key, canonical(entry)]),
  );
}

function stale(currentVersion: number): ProblemException {
  return conflict(
    'stale_version',
    'Someone changed this category since you loaded it. Reload and try again.',
    { currentVersion },
  );
}

function tooDeep(): ProblemException {
  return conflict(
    'category_too_deep',
    `Categories nest at most ${String(MAX_CATEGORY_DEPTH)} levels deep.`,
  );
}

/** The advisory lock that serializes category tree writes across API instances. */
export const CATEGORY_TREE_LOCK = 'catalog:category-tree';

/** Serializes category tree writes until the transaction ends. */
async function lockTree(tx: Transaction): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${CATEGORY_TREE_LOCK}))`);
}

async function isActive(tx: Transaction, id: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.id, id), isNull(categories.deletedAt)))
    .limit(1);
  return row !== undefined;
}

async function lockActive(tx: Transaction, id: string): Promise<CategoryRow> {
  const [row] = await tx
    .select(COLUMNS)
    .from(categories)
    .where(and(eq(categories.id, id), isNull(categories.deletedAt)))
    .for('update');
  if (row === undefined) throw notFound();
  return row;
}

/** Levels from the top down to the category, itself included. */
async function depthOf(tx: Transaction, id: string): Promise<number> {
  const result = await tx.execute(sql`
    WITH RECURSIVE ancestors AS (
      SELECT ${categories.id}, ${categories.parentId} FROM ${categories} WHERE ${categories.id} = ${id}
      UNION ALL
      SELECT c.id, c.parent_id FROM ${categories} c JOIN ancestors a ON c.id = a.parent_id
    )
    SELECT count(*) AS n FROM ancestors`);
  return countRowSchema.parse(result.rows[0]).n;
}

/** The category and every active category below it, with the subtree's number of levels. */
async function subtreeOf(
  tx: Transaction,
  id: string,
): Promise<{ subtreeIds: Set<string>; subtreeHeight: number }> {
  const result = await tx.execute(sql`
    WITH RECURSIVE subtree AS (
      SELECT ${categories.id}, 1 AS level FROM ${categories} WHERE ${categories.id} = ${id}
      UNION ALL
      SELECT c.id, s.level + 1 FROM ${categories} c
      JOIN subtree s ON c.parent_id = s.id
      WHERE c.deleted_at IS NULL
    )
    SELECT id, level FROM subtree`);
  const rows = z.array(subtreeRowSchema).parse(result.rows);
  return {
    subtreeIds: new Set(rows.map((row) => row.id)),
    subtreeHeight: Math.max(...rows.map((row) => row.level)),
  };
}

async function hasContents(tx: Transaction, id: string): Promise<boolean> {
  const [child] = await tx
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.parentId, id), isNull(categories.deletedAt)))
    .limit(1);
  if (child !== undefined) return true;
  const [product] = await tx
    .select({ id: products.id })
    .from(products)
    .where(and(eq(products.categoryId, id), isNull(products.deletedAt)))
    .limit(1);
  return product !== undefined;
}

function slugTaken(): ProblemException {
  return conflict('slug_taken', 'Another category already uses this slug, or once did.');
}

async function insertOrSlugTaken(
  tx: Transaction,
  values: typeof categories.$inferInsert,
): Promise<CategoryRow> {
  try {
    const [row] = await tx.insert(categories).values(values).returning(COLUMNS);
    if (row === undefined) throw new Error('Category insert returned no row');
    return row;
  } catch (error) {
    if (isUniqueViolation(error, 'categories_slug_unique')) throw slugTaken();
    throw error;
  }
}

async function updateOrSlugTaken(
  tx: Transaction,
  id: string,
  values: Partial<typeof categories.$inferInsert>,
): Promise<CategoryRow> {
  try {
    const [row] = await tx
      .update(categories)
      .set(values)
      .where(eq(categories.id, id))
      .returning(COLUMNS);
    if (row === undefined) throw new Error('Category update returned no row');
    return row;
  } catch (error) {
    if (isUniqueViolation(error, 'categories_slug_unique')) throw slugTaken();
    throw error;
  }
}
