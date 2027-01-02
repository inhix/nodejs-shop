import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { MAX_IMAGE_BYTES, MAX_TEXT_IMAGE_BYTES } from '@shop/contracts';
import type { ImageContentType, ImageUpload } from '@shop/contracts';
import { sql } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { ValidationProblemException } from '../http/validation.js';
import { OBJECT_STORAGE } from '../platform/storage/object-storage.js';
import type { ObjectStorage } from '../platform/storage/object-storage.js';
import { productImages } from './catalog.schema.js';
import { conflict } from './editing.js';
import { hasImageSignature, SIGNATURE_LENGTH } from '../platform/storage/image-files.js';
import { imageKey, keyContentType } from './images.js';
import type { ImageFolder } from './images.js';
import { forgetPhotoSizes } from './photo-sizes.js';

/** How long an upload form works. Long enough for a slow connection, short enough to leak little. */
const UPLOAD_EXPIRES_SECONDS = 10 * 60;

/** An upload is added within this time of being written, or not at all (#183 I7). */
export const MAX_UPLOAD_AGE_MS = 60 * 60 * 1000;

function maxBytesOf(folder: ImageFolder): number {
  return folder === 'texts' ? MAX_TEXT_IMAGE_BYTES : MAX_IMAGE_BYTES;
}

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
 * The storage side of staff image uploads (ADR 0015), the same for product images (#84) and
 * category images (#392) and images in texts (#636): the form the browser uploads with, then a
 * checked copy of the upload.
 */
@Injectable()
export class ImageUploadsService {
  private readonly logger = new Logger(ImageUploadsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  async createForm(
    folder: ImageFolder,
    keyId: string,
    contentType: ImageContentType,
  ): Promise<ImageUpload> {
    const key = imageKey(folder, keyId, contentType);
    const maxBytes = maxBytesOf(folder);
    const expiresAt = new Date(Date.now() + UPLOAD_EXPIRES_SECONDS * 1000);
    const form = await this.call(
      this.storage.presignUpload(key, {
        contentType,
        maxBytes,
        expiresInSeconds: UPLOAD_EXPIRES_SECONDS,
      }),
    );
    return {
      key,
      url: form.url,
      fields: { ...form.fields },
      maxBytes,
      expiresAt: expiresAt.toISOString(),
    };
  }

  /**
   * Copies an upload to a new key no form can write to, and checks the copy's bytes: the
   * upload's form stays valid for 10 minutes and could replace the upload after any check (ADR
   * 0015). Returns the copy's key; once it is recorded, the caller deletes the upload. `suffix`
   * ends the copy's name.
   */
  async copyUpload(folder: ImageFolder, uploadKey: string, suffix = ''): Promise<string> {
    const contentType = keyContentType(uploadKey, folder);
    if (contentType === undefined) {
      const owner = folder.startsWith('products/') ? 'product' : 'category';
      throw invalidUpload('foreign_key', `This key is not an upload for this ${owner}.`);
    }
    const keyId = await this.freshImageKeyId(uploadKey);
    await this.checkUploadAge(uploadKey);
    const key = imageKey(folder, `${keyId}${suffix}`, contentType);
    const maxBytes = maxBytesOf(folder);
    await this.call(this.storage.copy(uploadKey, key));
    if (!(await this.isImageFile(key, contentType, maxBytes))) {
      await this.deleteFile(key);
      await this.deleteFile(uploadKey);
      throw invalidUpload(
        'not_an_image',
        `The file is not a ${contentType} image of at most ${String(maxBytes)} bytes.`,
      );
    }
    return key;
  }

  /**
   * A new key ID for the image's own copy, read with a check that `uploadKey` is not already an
   * image's file: attaching it as an upload would delete that image's file afterwards.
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
  private async isImageFile(
    key: string,
    contentType: ImageContentType,
    maxBytes: number,
  ): Promise<boolean> {
    const object = await this.call(this.storage.head(key));
    const fits =
      object !== undefined &&
      object.size > 0 &&
      object.size <= maxBytes &&
      object.contentType === contentType;
    return (
      fits &&
      hasImageSignature(await this.call(this.storage.readStart(key, SIGNATURE_LENGTH)), contentType)
    );
  }

  async exists(key: string): Promise<boolean> {
    return (await this.call(this.storage.head(key))) !== undefined;
  }

  /** Deletes a photo that is no longer shown, with its smaller copies. Best effort, as below. */
  async deletePhoto(key: string): Promise<void> {
    const copies = await forgetPhotoSizes(this.db, key);
    await Promise.all([key, ...copies].map((file) => this.deleteFile(file)));
  }

  /** Best effort: a file left behind is removed by the orphan sweep. */
  async deleteFile(key: string): Promise<void> {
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
