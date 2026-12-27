import { Inject, Injectable } from '@nestjs/common';
import type {
  AddImageRequest,
  AdminProductImage,
  AdminProductImageList,
  ImageUpload,
  ImageUploadRequest,
  OrderImagesRequest,
  UpdateImageRequest,
} from '@shop/contracts';
import { and, eq, isNull, sql } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database, Transaction } from '../database/drizzle.js';
import { isUniqueViolation } from '../database/errors.js';
import { ValidationProblemException } from '../http/validation.js';
import { AuditService } from '../platform/audit/audit.service.js';
import type { AuditContext } from '../platform/audit/audit.service.js';
import { OutboxService } from '../platform/outbox/outbox.service.js';
import { OBJECT_STORAGE } from '../platform/storage/object-storage.js';
import type { ObjectStorage } from '../platform/storage/object-storage.js';
import { writeCatalogChanged } from './catalog.events.js';
import { productImages, products, productVariants } from './catalog.schema.js';
import { changedFields, conflict, notFound, staleVersion } from './editing.js';
import { ImageUploadsService } from './image-uploads.service.js';
import { IMAGE_COLUMNS, imagesOf, toAdminImages } from './images.js';
import type { ImageRow } from './images.js';

/**
 * Staff management of product images (#84, ADR 0015). The browser uploads the file straight to
 * storage with a presigned form; `add` then takes a checked copy of it (`ImageUploadsService`)
 * and records it. Storage is called outside database transactions, so a slow storage never holds a pooled connection.
 *
 * Image writes lock the product first, like variant writes, so the variant an image points to
 * cannot be deleted halfway and two writes never deadlock.
 */
@Injectable()
export class AdminImagesService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(ImageUploadsService) private readonly uploads: ImageUploadsService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  async createUpload(productId: string, request: ImageUploadRequest): Promise<ImageUpload> {
    // The key's file name is a fresh UUIDv7 from Postgres, read with the product check.
    const [product] = await this.db
      .select({ keyId: sql<string>`uuidv7()` })
      .from(products)
      .where(and(eq(products.id, productId), isNull(products.deletedAt)));
    if (product === undefined) throw notFound('product');

    return this.uploads.createForm(`products/${productId}`, product.keyId, request.contentType);
  }

  async add(
    productId: string,
    request: AddImageRequest,
    context: AuditContext,
  ): Promise<AdminProductImage> {
    const key = await this.uploads.copyUpload(`products/${productId}`, request.key);
    let image: ImageRow;
    try {
      image = await this.insertImage(productId, key, request, context);
    } catch (error) {
      await this.uploads.deleteFile(key);
      throw error;
    }
    // The upload is used up: its copy is the image.
    await this.uploads.deleteFile(request.key);
    return this.response(image);
  }

  private async response(row: ImageRow): Promise<AdminProductImage> {
    const [image] = await toAdminImages(this.db, this.storage, [row]);
    if (image === undefined) throw new Error('One row gives one image');
    return image;
  }

  private async insertImage(
    productId: string,
    key: string,
    request: AddImageRequest,
    context: AuditContext,
  ): Promise<ImageRow> {
    return this.db.transaction(async (tx) => {
      await lockActiveProduct(tx, productId, 'product');
      if (request.variantId !== null) await assertVariantOf(tx, request.variantId, productId);
      const [last] = await tx
        .select({ sortOrder: sql<number | null>`max(${productImages.sortOrder})` })
        .from(productImages)
        .where(eq(productImages.productId, productId));
      const [row] = await orConflict(
        tx
          .insert(productImages)
          .values({
            productId,
            variantId: request.variantId,
            s3Key: key,
            alt: request.alt,
            // New images go last.
            sortOrder: (last?.sortOrder ?? -1) + 1,
          })
          .returning(IMAGE_COLUMNS),
      );
      if (row === undefined) throw new Error('Image insert returned no row');
      await this.audit.record(
        {
          action: 'product_image.added',
          entityType: 'product_image',
          entityId: row.id,
          changes: {
            productId: { from: null, to: row.productId },
            key: { from: null, to: row.s3Key },
            variantId: { from: null, to: row.variantId },
            alt: { from: null, to: row.alt },
            sortOrder: { from: null, to: row.sortOrder },
          },
        },
        context,
        tx,
      );
      await writeCatalogChanged(this.outbox, 'product', productId, tx);
      return row;
    });
  }

  /**
   * Puts all the product's images in a new order (#466). Versions stay as they are: an edit of an
   * image's text or variant is not based on its place, so a new order must not refuse it.
   */
  async order(
    productId: string,
    request: OrderImagesRequest,
    context: AuditContext,
  ): Promise<AdminProductImageList> {
    const images = await this.db.transaction(async (tx) => {
      // Every image write locks the product first, so its images cannot change meanwhile.
      await lockActiveProduct(tx, productId, 'product');
      const current = new Map((await imagesOf(tx, productId)).map((image) => [image.id, image]));
      if (current.size !== request.ids.length || request.ids.some((id) => !current.has(id))) {
        throw conflict(
          'images_changed',
          "These are no longer exactly the product's images. Reload and try again.",
        );
      }
      for (const [place, id] of request.ids.entries()) {
        const before = current.get(id);
        if (before === undefined || before.sortOrder === place) continue;
        await tx.update(productImages).set({ sortOrder: place }).where(eq(productImages.id, id));
        await this.audit.record(
          {
            action: 'product_image.updated',
            entityType: 'product_image',
            entityId: id,
            changes: { sortOrder: { from: before.sortOrder, to: place } },
          },
          context,
          tx,
        );
      }
      await writeCatalogChanged(this.outbox, 'product', productId, tx);
      return imagesOf(tx, productId);
    });
    return { items: await toAdminImages(this.db, this.storage, images) };
  }

  async update(
    id: string,
    request: UpdateImageRequest,
    context: AuditContext,
  ): Promise<AdminProductImage> {
    const image = await this.db.transaction(async (tx) => {
      const current = await lockImage(tx, id);
      if (current.version !== request.version) throw staleVersion('image', current.version);
      const changes = changedFields(
        { alt: current.alt, variantId: current.variantId, sortOrder: current.sortOrder },
        request,
      );
      if (Object.keys(changes).length === 0) return current;
      if (request.variantId !== undefined && request.variantId !== null && 'variantId' in changes) {
        await assertVariantOf(tx, request.variantId, current.productId);
      }

      const [updated] = await tx
        .update(productImages)
        .set({
          ...(request.alt !== undefined && { alt: request.alt }),
          ...(request.variantId !== undefined && { variantId: request.variantId }),
          ...(request.sortOrder !== undefined && { sortOrder: request.sortOrder }),
          version: current.version + 1,
        })
        .where(eq(productImages.id, id))
        .returning(IMAGE_COLUMNS);
      if (updated === undefined) throw new Error('Image update returned no row');
      await this.audit.record(
        { action: 'product_image.updated', entityType: 'product_image', entityId: id, changes },
        context,
        tx,
      );
      await writeCatalogChanged(this.outbox, 'product', current.productId, tx);
      return updated;
    });
    return this.response(image);
  }

  /**
   * Deletes the row, then the file. If storage fails then, the image is already gone for
   * customers; the leftover file is removed by the orphan sweep (ADR 0015).
   */
  async remove(id: string, version: number, context: AuditContext): Promise<void> {
    const key = await this.db.transaction(async (tx) => {
      const current = await lockImage(tx, id);
      if (current.version !== version) throw staleVersion('image', current.version);
      await tx.delete(productImages).where(eq(productImages.id, id));
      await this.audit.record(
        {
          action: 'product_image.deleted',
          entityType: 'product_image',
          entityId: id,
          changes: { key: { from: current.s3Key, to: null } },
        },
        context,
        tx,
      );
      await writeCatalogChanged(this.outbox, 'product', current.productId, tx);
      return current.s3Key;
    });
    await this.uploads.deletePhoto(key);
  }
}

async function orConflict<T>(write: Promise<T>): Promise<T> {
  try {
    return await write;
  } catch (error) {
    if (isUniqueViolation(error, 'product_images_s3_key_unique')) {
      throw conflict('image_exists', 'This upload was already added.');
    }
    throw error;
  }
}

async function lockActiveProduct(tx: Transaction, id: string, what: string): Promise<void> {
  const [product] = await tx
    .select({ id: products.id })
    .from(products)
    .where(and(eq(products.id, id), isNull(products.deletedAt)))
    .for('update');
  if (product === undefined) throw notFound(what);
}

/** Locks the image's product, then the image (the order variant writes use too). */
async function lockImage(tx: Transaction, id: string): Promise<ImageRow> {
  const [found] = await tx
    .select({ productId: productImages.productId })
    .from(productImages)
    .where(eq(productImages.id, id));
  if (found === undefined) throw notFound('image');
  await lockActiveProduct(tx, found.productId, 'image');
  const [image] = await tx
    .select(IMAGE_COLUMNS)
    .from(productImages)
    .where(eq(productImages.id, id))
    .for('update');
  if (image === undefined) throw notFound('image');
  return image;
}

/** 400 at `/variantId` unless it is a live variant of the product. Runs under the product lock. */
async function assertVariantOf(tx: Transaction, variantId: string, productId: string) {
  const [variant] = await tx
    .select({ id: productVariants.id })
    .from(productVariants)
    .where(
      and(
        eq(productVariants.id, variantId),
        eq(productVariants.productId, productId),
        isNull(productVariants.deletedAt),
      ),
    );
  if (variant === undefined) {
    throw new ValidationProblemException([
      {
        in: 'body',
        pointer: '/variantId',
        code: 'unknown_variant',
        detail: 'No such variant of this product.',
      },
    ]);
  }
}
