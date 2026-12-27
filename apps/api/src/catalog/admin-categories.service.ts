import { Inject, Injectable } from '@nestjs/common';
import { MAX_CATEGORY_DEPTH } from '@shop/contracts';
import type {
  AdminCategory,
  AdminCategoryList,
  CreateCategoryRequest,
  ImageUpload,
  ImageUploadRequest,
  LocalizedText,
  OrderCategoriesRequest,
  SetCategoryImageRequest,
  UpdateCategoryRequest,
} from '@shop/contracts';
import { and, asc, count, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';

import { DRIZZLE } from '../database/database.module.js';
import type { Database, DbExecutor, Transaction } from '../database/drizzle.js';
import { isUniqueViolation } from '../database/errors.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { AuditService } from '../platform/audit/audit.service.js';
import type { AuditContext } from '../platform/audit/audit.service.js';
import { OutboxService } from '../platform/outbox/outbox.service.js';
import { OBJECT_STORAGE } from '../platform/storage/object-storage.js';
import type { ObjectStorage } from '../platform/storage/object-storage.js';
import { writeCatalogChanged } from './catalog.events.js';
import { categories, products } from './catalog.schema.js';
import { categoryMoveRefusal } from './category-tree.js';
import {
  conflict,
  notFound,
  sameValue,
  slugRequired,
  staleVersion,
  unknownCategory,
} from './editing.js';
import { ImageUploadsService } from './image-uploads.service.js';
import { imageFields, photoLinks } from './photo-sizes.js';
import type { PhotoLink } from './photo-sizes.js';
import { SerialQueue } from '../database/serial-queue.js';
import { rememberCategorySlug } from './old-slugs.js';
import { TextImagesService } from './text-images.service.js';
import { slugify } from './slug.js';

const COLUMNS = {
  id: categories.id,
  parentId: categories.parentId,
  slug: categories.slug,
  name: categories.name,
  description: categories.description,
  seoTitle: categories.seoTitle,
  seoDescription: categories.seoDescription,
  sortOrder: categories.sortOrder,
  imageKey: categories.imageKey,
  version: categories.version,
  createdAt: categories.createdAt,
  updatedAt: categories.updatedAt,
};

type CategoryRow = Omit<AdminCategory, 'imageUrl' | 'imageCopies' | 'createdAt' | 'updatedAt'> & {
  imageKey: string | null;
  createdAt: Date;
  updatedAt: Date;
};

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
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(ImageUploadsService) private readonly uploads: ImageUploadsService,
    @Inject(TextImagesService) private readonly textImages: TextImagesService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  private async toAdminCategory(row: CategoryRow, executor: DbExecutor): Promise<AdminCategory> {
    const linkOf = await photoLinks(executor, this.storage, keysOf([row]));
    return toAdminCategory(row, linkOf);
  }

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
      .select({ ...COLUMNS, productCount: count(products.id) })
      .from(categories)
      .leftJoin(products, and(eq(products.categoryId, categories.id), isNull(products.deletedAt)))
      .where(isNull(categories.deletedAt))
      .groupBy(categories.id)
      .orderBy(asc(categories.sortOrder), asc(categories.id));
    const linkOf = await photoLinks(this.db, this.storage, keysOf(rows));
    return {
      items: rows.map(({ productCount, ...row }) => ({
        ...toAdminCategory(row, linkOf),
        productCount,
      })),
    };
  }

  /**
   * One parent's subcategories in a new order (#442), numbered from 0. The request names all of
   * them, so an order made from an old list never quietly places a category it did not know of.
   */
  async order(request: OrderCategoriesRequest, context: AuditContext): Promise<AdminCategoryList> {
    await this.writeTree(async (tx) => {
      const siblings = await tx
        .select({
          id: categories.id,
          sortOrder: categories.sortOrder,
          version: categories.version,
        })
        .from(categories)
        .where(
          and(
            request.parentId === null
              ? isNull(categories.parentId)
              : eq(categories.parentId, request.parentId),
            isNull(categories.deletedAt),
          ),
        )
        .orderBy(asc(categories.id))
        .for('update');
      const current = new Map(siblings.map((sibling) => [sibling.id, sibling]));
      if (current.size !== request.ids.length || request.ids.some((id) => !current.has(id))) {
        throw conflict(
          'categories_changed',
          "These are no longer exactly the parent's subcategories. Reload and try again.",
        );
      }
      for (const [place, id] of request.ids.entries()) {
        const before = current.get(id);
        if (before === undefined || before.sortOrder === place) continue;
        await tx
          .update(categories)
          .set({ sortOrder: place, version: before.version + 1 })
          .where(eq(categories.id, id));
        await this.audit.record(
          {
            action: 'category.updated',
            entityType: 'category',
            entityId: id,
            changes: { sortOrder: { from: before.sortOrder, to: place } },
          },
          context,
          tx,
        );
        await writeCatalogChanged(this.outbox, 'category', id, tx);
      }
    });
    return this.list();
  }

  async create(request: CreateCategoryRequest, context: AuditContext): Promise<AdminCategory> {
    const slug = request.slug ?? slugify(request.name.uk);
    if (slug === '') throw slugRequired();
    await this.textImages.assertStored(request.description);
    return this.writeTree(async (tx) => {
      if (request.parentId !== null) {
        if (!(await isActive(tx, request.parentId))) throw unknownCategory('/parentId');
        if ((await depthOf(tx, request.parentId)) + 1 > MAX_CATEGORY_DEPTH) throw tooDeep();
      }
      const row = await insertOrSlugTaken(tx, {
        parentId: request.parentId,
        slug,
        name: request.name,
        description: request.description,
        seoTitle: request.seoTitle,
        seoDescription: request.seoDescription,
        sortOrder: request.sortOrder,
      });
      await rememberCategorySlug(tx, row.id, null, row.slug);
      await this.audit.record(
        {
          action: 'category.created',
          entityType: 'category',
          entityId: row.id,
          changes: {
            name: { from: null, to: row.name },
            slug: { from: null, to: row.slug },
            ...addedTexts(row),
            parentId: { from: null, to: row.parentId },
          },
        },
        context,
        tx,
      );
      await writeCatalogChanged(this.outbox, 'category', row.id, tx);
      return this.toAdminCategory(row, tx);
    });
  }

  async update(
    id: string,
    request: UpdateCategoryRequest,
    context: AuditContext,
  ): Promise<AdminCategory> {
    await this.textImages.assertStored(request.description);
    return this.writeTree(async (tx) => {
      const current = await lockActive(tx, id);
      if (current.version !== request.version) throw staleVersion('category', current.version);

      // Only fields that are sent and differ count; an edit that changes nothing is a no-op.
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      const track = (field: string, before: unknown, after: unknown) => {
        if (after !== undefined && !sameValue(before, after)) {
          changes[field] = { from: before, to: after };
        }
      };
      track('name', current.name, request.name);
      track('description', current.description, request.description);
      track('seoTitle', current.seoTitle, request.seoTitle);
      track('seoDescription', current.seoDescription, request.seoDescription);
      track('slug', current.slug, request.slug);
      track('parentId', current.parentId, request.parentId);
      track('sortOrder', current.sortOrder, request.sortOrder);
      if (Object.keys(changes).length === 0) return this.toAdminCategory(current, tx);

      if (request.parentId !== undefined && 'parentId' in changes) {
        if (request.parentId !== null && !(await isActive(tx, request.parentId))) {
          throw unknownCategory('/parentId');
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
        ...(request.description !== undefined && { description: request.description }),
        ...(request.seoTitle !== undefined && { seoTitle: request.seoTitle }),
        ...(request.seoDescription !== undefined && { seoDescription: request.seoDescription }),
        ...(request.slug !== undefined && { slug: request.slug }),
        ...(request.parentId !== undefined && { parentId: request.parentId }),
        ...(request.sortOrder !== undefined && { sortOrder: request.sortOrder }),
        version: current.version + 1,
      });
      await rememberCategorySlug(tx, id, current.slug, updated.slug);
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
      await writeCatalogChanged(this.outbox, 'category', id, tx);
      return this.toAdminCategory(updated, tx);
    });
  }

  /** Soft delete. Its slug stays taken, like every catalog slug (catalog.schema.ts). */
  async remove(id: string, version: number, context: AuditContext): Promise<void> {
    const imageKey = await this.writeTree(async (tx) => {
      const current = await lockActive(tx, id);
      if (current.version !== version) throw staleVersion('category', current.version);
      if (await hasContents(tx, id)) {
        throw conflict(
          'category_not_empty',
          'Move or delete its subcategories and products first.',
        );
      }
      await tx
        .update(categories)

        .set({ deletedAt: new Date(), imageKey: null, version: current.version + 1 })
        .where(eq(categories.id, id));
      await this.audit.record(
        { action: 'category.deleted', entityType: 'category', entityId: id },
        context,
        tx,
      );
      await writeCatalogChanged(this.outbox, 'category', id, tx);
      return current.imageKey;
    });
    if (imageKey !== null) await this.uploads.deletePhoto(imageKey);
  }

  /** Step 1 of an image upload (#392): a form for a file under this category. */
  async createImageUpload(id: string, request: ImageUploadRequest): Promise<ImageUpload> {
    const [category] = await this.db
      .select({ keyId: sql<string>`uuidv7()` })
      .from(categories)
      .where(and(eq(categories.id, id), isNull(categories.deletedAt)));
    if (category === undefined) throw notFound('category');
    return this.uploads.createForm(`categories/${id}`, category.keyId, request.contentType);
  }

  /**
   * Step 2: a checked copy of the upload becomes the category's image. Storage is called outside
   * the transaction; the file it replaces goes last, when nothing shows it any more.
   */
  async setImage(
    id: string,
    request: SetCategoryImageRequest,
    context: AuditContext,
  ): Promise<AdminCategory> {
    const key = await this.uploads.copyUpload(`categories/${id}`, request.key);
    let saved: { category: AdminCategory; replaced: string | null };
    try {
      saved = await this.writeImage(id, request.version, key, context);
    } catch (error) {
      await this.uploads.deleteFile(key);
      throw error;
    }
    await this.uploads.deleteFile(request.key);
    if (saved.replaced !== null) await this.uploads.deletePhoto(saved.replaced);
    return saved.category;
  }

  /** Customers then see the newest product's image instead. */
  async removeImage(id: string, version: number, context: AuditContext): Promise<AdminCategory> {
    const { category, replaced } = await this.writeImage(id, version, null, context);
    if (replaced !== null) await this.uploads.deletePhoto(replaced);
    return category;
  }

  /** Not a tree write: the row's lock is enough. */
  private async writeImage(
    id: string,
    version: number,
    key: string | null,
    context: AuditContext,
  ): Promise<{ category: AdminCategory; replaced: string | null }> {
    return this.db.transaction(async (tx) => {
      const current = await lockActive(tx, id);
      if (current.version !== version) throw staleVersion('category', current.version);
      if (current.imageKey === key) {
        return { category: await this.toAdminCategory(current, tx), replaced: null };
      }
      const updated = await updateOrSlugTaken(tx, id, {
        imageKey: key,
        version: current.version + 1,
      });
      await this.audit.record(
        {
          action: 'category.updated',
          entityType: 'category',
          entityId: id,
          changes: { image: { from: current.imageKey, to: key } },
        },
        context,
        tx,
      );
      await writeCatalogChanged(this.outbox, 'category', id, tx);
      return { category: await this.toAdminCategory(updated, tx), replaced: current.imageKey };
    });
  }
}

function keysOf(rows: readonly CategoryRow[]): string[] {
  return rows.flatMap((row) => (row.imageKey === null ? [] : [row.imageKey]));
}

function toAdminCategory(
  { imageKey, ...row }: CategoryRow,
  linkOf: (key: string) => PhotoLink,
): AdminCategory {
  return {
    ...row,
    ...imageFields(imageKey === null ? null : linkOf(imageKey)),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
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
  if (row === undefined) throw notFound('category');
  return row;
}

/** Levels from the top down to the category, itself included. */
async function depthOf(tx: Transaction, id: string): Promise<number> {
  const result = await tx.execute(sql`
    WITH RECURSIVE ancestors AS (
      SELECT ${categories.id}, ${categories.parentId}, 1 AS level
      FROM ${categories} WHERE ${categories.id} = ${id}
      UNION ALL
      SELECT c.id, c.parent_id, a.level + 1 FROM ${categories} c JOIN ancestors a ON c.id = a.parent_id
      -- A tree is never deeper; the bound stops a cycle from running forever (#105).
      WHERE a.level <= ${MAX_CATEGORY_DEPTH}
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
      -- Bounded like ancestors (#105).
      WHERE c.deleted_at IS NULL AND s.level <= ${MAX_CATEGORY_DEPTH}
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

/** The optional texts a new category starts with, for the audit log. */
function addedTexts(row: CategoryRow): Record<string, { from: null; to: LocalizedText }> {
  const { description, seoTitle, seoDescription } = row;
  return {
    ...(description !== null && { description: { from: null, to: description } }),
    ...(seoTitle !== null && { seoTitle: { from: null, to: seoTitle } }),
    ...(seoDescription !== null && { seoDescription: { from: null, to: seoDescription } }),
  };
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
