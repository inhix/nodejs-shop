import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { MAX_IMAGE_BYTES } from '@shop/contracts';
import type {
  AddImageRequest,
  AdminProductImage,
  ImageContentType,
  ImageUpload,
  ImageUploadRequest,
  UpdateImageRequest,
} from '@shop/contracts';
import { and, eq, isNull, sql } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database, Transaction } from '../database/drizzle.js';
import { isUniqueViolation } from '../database/errors.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { ValidationProblemException } from '../http/validation.js';
import { AuditService } from '../platform/audit/audit.service.js';
import type { AuditContext } from '../platform/audit/audit.service.js';
import { OBJECT_STORAGE } from '../platform/storage/object-storage.js';
import type { ObjectStorage } from '../platform/storage/object-storage.js';
import { productImages, products, productVariants } from './catalog.schema.js';
import { changedFields, conflict, notFound, staleVersion } from './editing.js';
import {
  hasImageSignature,
  IMAGE_COLUMNS,
  imageKey,
  keyContentType,
  SIGNATURE_LENGTH,
  toAdminImage,
} from './images.js';
import type { ImageRow } from './images.js';

/** How long an upload form works. Long enough for a slow connection, short enough to leak little. */
const UPLOAD_EXPIRES_SECONDS = 10 * 60;

/** An upload is added within this time of being written, or not at all (#183 I7). */
export const MAX_UPLOAD_AGE_MS = 60 * 60 * 1000;

function invalidUpload(code: string, detail: string): ValidationProblemException {
  return new ValidationProblemException([{ in: 'body', pointer: '/key', code, detail }]);
}

/** Storage is down or slow: the staff member can retry; nothing was saved. */
function storageUnavailable(): ProblemException {
  return new ProblemException(HttpStatus.SERVICE_UNAVAILABLE, {
    code: 'storage_unavailable',
    detail: 'Image storage is not responding. Nothing was saved; try again in a minute.',
    headers: { 'Retry-After': '60' },
  });
}

/**
 * Staff management of product images (#84, ADR 0015). The browser uploads the file straight to
 * storage with a presigned form; `add` then copies it to the image's own key, checks the copy
 * and records it. Storage is
 * called outside database transactions, so a slow storage never holds a pooled connection.
 *
 * Image writes lock the product first, like variant writes, so the variant an image points to
 * cannot be deleted halfway and two writes never deadlock.
 */
@Injectable()
export class AdminImagesService {
  private readonly logger = new Logger(AdminImagesService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  async createUpload(productId: string, request: ImageUploadRequest): Promise<ImageUpload> {
    // The key's file name is a fresh UUIDv7 from Postgres, read with the product check.
    const [product] = await this.db
      .select({ keyId: sql<string>`uuidv7()` })
      .from(products)
      .where(and(eq(products.id, productId), isNull(products.deletedAt)));
    if (product === undefined) throw notFound('product');

    const key = imageKey(productId, product.keyId, request.contentType);
    const expiresAt = new Date(Date.now() + UPLOAD_EXPIRES_SECONDS * 1000);
    const form = await this.call(
      this.storage.presignUpload(key, {
        contentType: request.contentType,
        maxBytes: MAX_IMAGE_BYTES,
        expiresInSeconds: UPLOAD_EXPIRES_SECONDS,
      }),
    );
    return {
      key,
      url: form.url,
      fields: { ...form.fields },
      maxBytes: MAX_IMAGE_BYTES,
      expiresAt: expiresAt.toISOString(),
    };
  }

  async add(
    productId: string,
    request: AddImageRequest,
    context: AuditContext,
  ): Promise<AdminProductImage> {
    const contentType = keyContentType(request.key, productId);
    if (contentType === undefined) {
      throw invalidUpload('foreign_key', 'This key is not an upload for this product.');
    }
    const imageKeyId = await this.freshImageKeyId(request.key);
    await this.checkUploadAge(request.key);
    // Attach a copy at a new key no form can write to, and check the copy's bytes: the upload's
    // form stays valid for 10 minutes and could replace the upload after any check (ADR 0015).
    const key = imageKey(productId, imageKeyId, contentType);
    await this.call(this.storage.copy(request.key, key));
    if (!(await this.isImageFile(key, contentType))) {
      await this.deleteFile(key);
      await this.deleteFile(request.key);
      throw invalidUpload(
        'not_an_image',
        `The file is not a ${contentType} image of at most ${String(MAX_IMAGE_BYTES)} bytes.`,
      );
    }

    let image: ImageRow;
    try {
      image = await this.insertImage(productId, key, request, context);
    } catch (error) {
      await this.deleteFile(key);
      throw error;
    }
    // The upload is used up: its copy is the image.
    await this.deleteFile(request.key);
    return toAdminImage(image, this.storage);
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
      return row;
    });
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
      return updated;
    });
    return toAdminImage(image, this.storage);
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
      return current.s3Key;
    });
    await this.deleteFile(key);
  }

  /**
   * A new key ID for the image's own copy, read with a check that `uploadKey` is not already an
   * image's file: adding it as an upload would delete that image's file afterwards.
   */
  private async freshImageKeyId(uploadKey: string): Promise<string> {
    const result = await this.db.execute<{ keyId: string; taken: boolean }>(
      sql`SELECT uuidv7() AS "keyId",
        EXISTS (SELECT 1 FROM ${productImages} WHERE ${productImages.s3Key} = ${uploadKey}) AS taken`,
    );
    const [row] = result.rows;
    if (row === undefined) throw new Error('uuidv7() returned no row');
    if (row.taken) throw conflict('image_exists', 'This file is already an image.');
    return row.keyId;
  }

  /** The upload exists and is recent. */
  private async checkUploadAge(key: string): Promise<void> {
    const object = await this.call(this.storage.head(key));
    if (object === undefined) {
      throw invalidUpload(
        'upload_missing',
        'No file was uploaded to this key, its upload form expired first, or it was already added.',
      );
    }
    // Forms last 10 minutes; an hour leaves room for a slow form. An older file may already be
    // on its way out through the orphan sweep, so it is not attached (#183 I7, Q6).
    if (Date.now() - object.lastModified.getTime() > MAX_UPLOAD_AGE_MS) {
      throw invalidUpload(
        'upload_expired',
        'This upload is too old to add. Upload the file again.',
      );
    }
  }

  /**
   * The file is what its key promises: within the size limit, of the declared type, and
   * starting with that type's signature. Storage already enforced the first two through the
   * form's policy; this also covers a misconfigured storage.
   */
  private async isImageFile(key: string, contentType: ImageContentType): Promise<boolean> {
    const object = await this.call(this.storage.head(key));
    const fits =
      object !== undefined &&
      object.size > 0 &&
      object.size <= MAX_IMAGE_BYTES &&
      object.contentType === contentType;
    return (
      fits &&
      hasImageSignature(await this.call(this.storage.readStart(key, SIGNATURE_LENGTH)), contentType)
    );
  }

  /** Best effort: a file left behind is removed by the orphan sweep. */
  private async deleteFile(key: string): Promise<void> {
    try {
      await this.storage.delete(key);
    } catch (error) {
      this.logger.warn({ err: error, key }, 'Could not delete an image file; left for the sweep');
    }
  }

  private async call<T>(request: Promise<T>): Promise<T> {
    try {
      return await request;
    } catch (error) {
      this.logger.warn({ err: error }, 'Image storage request failed');
      throw storageUnavailable();
    }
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
